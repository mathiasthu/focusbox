// Two devices, one note, and somebody who types while a sync is on its way. Both texts must
// survive: one as the note, the other as a backup copy.
import { beforeAll, describe, expect, it } from "vitest";
import { adkFromBase64, decryptBlob, initCrypto } from "./crypto";
import { ConflictError } from "./api";
import { SyncManager, type LocalSnapshot } from "./syncManager";
import type { SyncPersist } from "./syncStore";
import type { OwnerRecord } from "./syncOwner";
import type { NotesDoc } from "./store";

const doc = (...lines: string[]): NotesDoc => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const text = (d: unknown): string =>
  ((d as { content?: { content?: { text?: string }[] }[] })?.content ?? []).map((p) => (p.content ?? []).map((t) => t.text).join("")).join(" / ");

let clock = 1_800_000_000_000;
const now = () => (clock += 10);

/** One account on a server that keeps what it is given. `onManifest` runs while a sync waits for it. */
function server() {
  const users = new Map<string, object>();
  const blobs = new Map<string, { ciphertext: string; nonce: string; version: number }>();
  const hooks: { onManifest?: () => void } = {};
  const tokens = { access_token: "a", refresh_token: "r", token_type: "bearer" };
  const api = {
    signup: async (email: string, body: object) => (users.set(email, body), tokens),
    login: async (email: string) => ({ ...tokens, ...users.get(email) }),
    getAccount: async () => ({ email: "", billing_enabled: false, sync_enabled: true, subscription_status: "none", current_period_end: null }),
    getManifest: async () => {
      const list = [...blobs].map(([key, b]) => ({ key, version: b.version, updated_at: "" }));
      const once = hooks.onManifest;
      hooks.onManifest = undefined;
      once?.();
      return list;
    },
    getBlob: async (_: string, key: string) => ({ key, updated_at: "", ...blobs.get(key)! }),
    pushBlob: async (_: string, b: { key: string; ciphertext: string; nonce: string; base_version?: number }) => {
      const v = blobs.get(b.key)?.version ?? 0;
      if (v !== (b.base_version ?? 0)) throw new ConflictError(v);
      blobs.set(b.key, { ciphertext: b.ciphertext, nonce: b.nonce, version: v + 1 });
      return { key: b.key, version: v + 1 };
    },
    deleteBlob: async (_: string, key: string) => void blobs.delete(key),
  };
  return { api: api as never, blobs, hooks };
}

function device(api: never, notesDoc: NotesDoc) {
  const local: LocalSnapshot = {
    tasks: [], notesDoc, habits: [],
    settings: { theme: "system", accent: "clay", spotifyEnabled: false, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" },
  };
  let saved: SyncPersist | null = null;
  let owner: OwnerRecord | null = null;
  const hooks: { onSave?: () => void } = {};
  const mgr = new SyncManager({
    api, now,
    scheduler: { set: () => 0, clear: () => {} }, // syncs run only when the test says so
    persist: {
      load: async () => saved,
      save: async (p) => {
        saved = p;
        const once = hooks.onSave;
        hooks.onSave = undefined;
        once?.();
      },
      clear: async () => void (saved = null),
      newDeviceId: () => "d",
    },
    owner: { load: async () => owner, save: async (r) => void (owner = r) },
    getLocal: () => local,
    onMerged: (m) => void (local.notesDoc = m.notesDoc),
    onChange: () => {},
  });
  const type = (d: NotesDoc) => {
    local.notesDoc = d;
    mgr.notifyNotesChanged(now());
  };
  return { mgr, local, hooks, type, adk: () => adkFromBase64(saved!.adk) };
}

async function pair() {
  const s = server();
  const phone = device(s.api, doc("note"));
  await phone.mgr.signup("a@example.invalid", "a perfectly fine phrase");
  const mac = device(s.api, null);
  await mac.mgr.login("a@example.invalid", "a perfectly fine phrase");
  expect(text(mac.local.notesDoc)).toBe("note");
  const copies = () =>
    [...s.blobs].filter(([k]) => k.startsWith("notes_conflict:")).map(([k, b]) => text(JSON.parse(decryptBlob(b.ciphertext, b.nonce, mac.adk(), k)).doc));
  return { s, phone, mac, copies };
}

beforeAll(async () => {
  await initCrypto();
});

describe("both devices changed the note before they could sync", () => {
  async function both(editing: boolean) {
    const x = await pair();
    x.mac.type(doc("note mac"));
    x.phone.type(doc("note phone")); // the later one
    await x.phone.mgr.syncNow();
    x.mac.local.editingNotes = editing;
    await x.mac.mgr.syncNow();
    const mac = text(x.mac.local.notesDoc);
    await x.phone.mgr.syncNow();
    expect(text(x.phone.local.notesDoc)).toBe(mac);
    return { mac, copies: x.copies() };
  }
  it("the words being typed right now stay, and the other text is the backup copy", async () => {
    expect(await both(true)).toEqual({ mac: "note mac", copies: ["note phone"] });
  });
  it("nobody typing: the later one shows, as before", async () => {
    expect(await both(false)).toEqual({ mac: "note phone", copies: ["note mac"] });
  });
  it("a cursor in a note that is already synced holds nothing back", async () => {
    const x = await pair();
    x.mac.type(doc("note mac"));
    await x.mac.mgr.syncNow();
    await x.phone.mgr.syncNow();
    x.phone.type(doc("note mac", "phone"));
    await x.phone.mgr.syncNow();
    x.mac.local.editingNotes = true;
    await x.mac.mgr.syncNow();
    expect(text(x.mac.local.notesDoc)).toBe("note mac / phone");
    expect(x.copies()).toEqual([]);
  });
});

describe("typing while a sync is on its way", () => {
  for (const [when, hook] of [
    ["while the sync waits for the server", (x: Awaited<ReturnType<typeof pair>>, fn: () => void) => void (x.s.hooks.onManifest = fn)],
    ["while the desktop app stores the result", (x: Awaited<ReturnType<typeof pair>>, fn: () => void) => void (x.mac.hooks.onSave = fn)],
  ] as const) {
    it(`keeps the other device's text as a backup copy (${when})`, async () => {
      const x = await pair();
      x.phone.type(doc("note", "from the phone"));
      await x.phone.mgr.syncNow();
      hook(x, () => x.mac.type(doc("note typed")));
      await x.mac.mgr.syncNow();
      expect(text(x.mac.local.notesDoc)).toBe("note typed"); // not taken away under the cursor
      await x.mac.mgr.syncNow();
      await x.phone.mgr.syncNow();
      expect(text(x.phone.local.notesDoc)).toBe("note typed");
      expect(x.copies()).toEqual(["note / from the phone"]);
      expect(x.mac.mgr.snapshot().hadNotesConflict).toBe(true);
    });

    it(`makes no copy when nothing came from another device (${when})`, async () => {
      const x = await pair();
      x.mac.type(doc("note t"));
      hook(x, () => x.mac.type(doc("note typed")));
      await x.mac.mgr.syncNow();
      expect(text(x.mac.local.notesDoc)).toBe("note typed");
      await x.mac.mgr.syncNow();
      await x.phone.mgr.syncNow();
      expect(text(x.phone.local.notesDoc)).toBe("note typed");
      expect(x.copies()).toEqual([]);
    });
  }
});
