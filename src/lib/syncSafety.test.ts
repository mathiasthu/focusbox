/**
 * What syncOnce does when something is off: an old note put back by the server, a damaged
 * blob, a refused backup copy, impossible version numbers, two devices starting at once.
 * The rule in every case: no text disappears without a copy, and nothing false is remembered.
 */
import { beforeAll, describe, expect, it } from "vitest";
import sodium from "libsodium-wrappers-sumo";
import { createAccount, decryptBlob, encryptBlob, initCrypto } from "./crypto";
import { ApiError, ConflictError, type BlobData, type ManifestEntry, type PushBody, type PushResult, type SyncApi } from "./api";
import { emptySyncState, syncOnce, SyncBusyError, SyncIntegrityError, type LocalData, type SyncState } from "./sync";
import type { NotesValue, SyncedTask } from "./syncTypes";

let adk: Uint8Array;
beforeAll(async () => {
  await initCrypto();
  await sodium.ready;
  adk = (await createAccount("safety@example.com", "pw")).session.adk;
});

type Doc = Record<string, unknown>;
const doc = (...lines: string[]): Doc => ({
  type: "doc",
  content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const NOW = 1_800_000_000_000;

class Server implements SyncApi {
  blobs = new Map<string, { ciphertext: string; nonce: string; version: number }>();
  pushes = 0;
  gets = 0;
  copyLimit = 50;
  /** answer every push of this key with a conflict, although nothing changed */
  alwaysConflict: string | null = null;
  /** runs before a push is handled, to let another device be faster */
  before: ((body: PushBody) => Promise<void> | void) | null = null;
  replyVersion: unknown = undefined;
  blobVersion: unknown = undefined;
  conflictVersion: unknown = undefined;

  async getManifest(): Promise<ManifestEntry[]> {
    return [...this.blobs].map(([key, b]) => ({ key, version: b.version, updated_at: "2026-01-01T00:00:00Z" }));
  }
  async getBlob(_t: string, key: string): Promise<BlobData> {
    this.gets++;
    const b = this.blobs.get(key);
    if (!b) throw new ApiError(404, "not found");
    return { key, ...b, version: (this.blobVersion ?? b.version) as number, updated_at: "x" };
  }
  async pushBlob(_t: string, body: PushBody): Promise<PushResult> {
    const before = this.before;
    this.before = null;
    await before?.(body);
    this.pushes++;
    if (body.key.startsWith("notes_conflict:") && this.copies().length >= this.copyLimit) {
      throw new ApiError(413, "too many notes backups");
    }
    const cur = this.blobs.get(body.key)?.version ?? 0;
    if (this.alwaysConflict === body.key || cur !== (body.base_version ?? 0)) {
      throw new ConflictError((this.conflictVersion ?? cur) as number);
    }
    this.blobs.set(body.key, { ciphertext: body.ciphertext, nonce: body.nonce, version: cur + 1 });
    return { key: body.key, version: (this.replyVersion ?? cur + 1) as number };
  }
  async deleteBlob(_t: string, key: string): Promise<void> {
    this.blobs.delete(key);
  }
  copies(): string[] {
    return [...this.blobs.keys()].filter((k) => k.startsWith("notes_conflict:"));
  }
  read<T>(key: string): T {
    const b = this.blobs.get(key)!;
    return JSON.parse(decryptBlob(b.ciphertext, b.nonce, adk, key)) as T;
  }
  copyDocs(): unknown[] {
    return this.copies().map((k) => this.read<NotesValue>(k).doc);
  }
  seed(key: string, value: unknown): void {
    const version = (this.blobs.get(key)?.version ?? 0) + 1;
    this.blobs.set(key, { ...encryptBlob(JSON.stringify(value), adk, key), version });
  }
  /** As an app from before v0.2.19 stored it: nothing in it says which blob it is. */
  seedOldFormat(key: string, value: unknown): void {
    const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(JSON.stringify(value), null, null, nonce, adk);
    this.blobs.set(key, { ciphertext: sodium.to_base64(ct), nonce: sodium.to_base64(nonce), version: 1 });
  }
  isOldFormat(key: string): boolean {
    const b = this.blobs.get(key)!;
    try {
      sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, sodium.from_base64(b.ciphertext), null, sodium.from_base64(b.nonce), adk);
      return true;
    } catch {
      return false;
    }
  }
}

const SETTINGS = { theme: "system", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" };

/** One device: its data, its sync state, and what it had to keep to itself. */
class Device {
  data: LocalData;
  state: SyncState = emptySyncState();
  kept: NotesValue[] = [];
  now = NOW;
  constructor(private server: SyncApi, note: Doc | null = null, at = 0, over: Partial<LocalData> = {}) {
    this.data = { tasks: [], habits: [], notes: { doc: note, updated_at: at }, settings: { ...SETTINGS, updated_at: 0 }, ...over };
  }
  write(d: Doc, at: number): void {
    this.data = { ...this.data, notes: { doc: d, updated_at: at } };
  }
  async sync(): Promise<void> {
    const res = await syncOnce({
      api: this.server,
      token: "t",
      adk,
      local: { ...this.data, notes: { doc: this.data.notes.doc, updated_at: this.data.notes.updated_at } },
      state: this.state,
      now: this.now,
      keepCopy: async (v) => void this.kept.push(v),
    });
    this.data = res.local;
    this.state = JSON.parse(JSON.stringify(res.state)); // as it comes back after a restart
  }
  get note(): unknown {
    return this.data.notes.doc;
  }
}

const task = (id: string, over: Partial<SyncedTask> = {}): SyncedTask => ({ id, text: id, done: false, order: 0, updated_at: 5, ...over });

describe("an old note put back by the server (20)", () => {
  /** Mac wrote week 1 and then week 2; the server hands a new laptop week 1 as the latest. */
  async function putBack() {
    const s = new Server();
    const mac = new Device(s, doc("week 1"), 100);
    await mac.sync();
    const old = { ...s.blobs.get("notes")! };
    mac.write(doc("week 1", "week 2"), 200);
    await mac.sync();
    s.blobs.set("notes", { ...old, version: s.blobs.get("notes")!.version });
    const laptop = new Device(s);
    await laptop.sync();
    expect(laptop.note).toEqual(doc("week 1"));
    return { s, mac, laptop };
  }

  it("keeps the newer note as a backup when the old one was edited further", async () => {
    const { s, mac, laptop } = await putBack();
    laptop.write(doc("week 1", "typed on the laptop"), 300);
    await laptop.sync();
    await mac.sync();
    expect(mac.note).toEqual(doc("week 1", "typed on the laptop"));
    expect(s.copyDocs()).toEqual([doc("week 1", "week 2")]);
  });

  it("also when the laptop saved many times before the Mac looked", async () => {
    // It uploads after every short pause in the typing, so this is the normal case. Looking
    // only at the last upload, everything would seem fine.
    const { s, mac, laptop } = await putBack();
    for (let i = 0; i < 5; i++) {
      laptop.write(doc("week 1", "typed on the laptop".slice(0, 5 + i)), 300 + i);
      await laptop.sync();
    }
    await mac.sync();
    expect(s.copyDocs()).toEqual([doc("week 1", "week 2")]);
    // and once is enough
    laptop.write(doc("week 1", "typed on the laptop"), 400);
    await laptop.sync();
    await mac.sync();
    expect(mac.note).toEqual(doc("week 1", "typed on the laptop"));
    expect(s.copies()).toHaveLength(1);
  });

  it("a third device that only read the newer note keeps it too", async () => {
    const s = new Server();
    const mac = new Device(s, doc("a"), 100);
    await mac.sync();
    const phone = new Device(s);
    mac.write(doc("a", "b"), 200);
    await mac.sync();
    const old = { ...s.blobs.get("notes")! };
    mac.write(doc("a", "b", "c"), 250);
    await mac.sync();
    await phone.sync();
    phone.write(doc("a", "b", "c", "phone"), 280);
    await phone.sync();
    await mac.sync(); // only reads
    s.blobs.set("notes", { ...old, version: s.blobs.get("notes")!.version });
    const laptop = new Device(s);
    await laptop.sync();
    laptop.write(doc("a", "b", "laptop"), 300);
    await laptop.sync();
    await mac.sync();
    expect(s.copyDocs()).toContainEqual(doc("a", "b", "c", "phone"));
  });

  it("makes no backups when two devices simply take turns", async () => {
    const s = new Server();
    const a = new Device(s, doc("start"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    let at = 20;
    const lines = ["start"];
    for (let round = 0; round < 6; round++) {
      for (const d of [a, b]) {
        await d.sync();
        for (let k = 0; k < 3; k++) {
          lines.push(`line ${round}-${k}`);
          d.write(doc(...lines), (at += 10));
          await d.sync();
          if (k === 1) await (d === a ? b : a).sync(); // the other one looks in between
        }
      }
    }
    await a.sync();
    await b.sync();
    expect(a.note).toEqual(doc(...lines));
    expect(b.note).toEqual(doc(...lines));
    expect(s.copies()).toEqual([]);
  });

  it("makes no backup either when a device was away for a while", async () => {
    const s = new Server();
    const a = new Device(s, doc("1"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    for (let i = 2; i < 8; i++) {
      a.write(doc(String(i)), i * 10);
      await a.sync();
    }
    await b.sync();
    expect(b.note).toEqual(doc("7"));
    b.write(doc("8"), 80);
    await b.sync();
    await a.sync();
    expect(a.note).toEqual(doc("8"));
    expect(s.copies()).toEqual([]);
  });

  it("one real conflict makes one backup, not one per device", async () => {
    const s = new Server();
    const a = new Device(s, doc("base"), 10);
    await a.sync();
    const b = new Device(s);
    const c = new Device(s);
    await b.sync();
    await c.sync();
    a.write(doc("base", "from a"), 20);
    b.write(doc("base", "from b"), 25);
    await a.sync();
    await c.sync();
    await b.sync();
    for (const d of [a, c, b, a, c, b]) await d.sync();
    for (const d of [a, b, c]) expect(d.note).toEqual(doc("base", "from b"));
    expect(s.copyDocs()).toEqual([doc("base", "from a")]);
  });

  it("says which note an edit was based on, and leaves it out on the very first one", async () => {
    const s = new Server();
    const a = new Device(s, doc("1"), 10);
    await a.sync();
    expect(s.read<NotesValue>("notes")).toEqual({ doc: doc("1"), updated_at: 10 });
    const b = new Device(s);
    await b.sync();
    b.write(doc("2"), 20);
    await b.sync();
    expect(s.read<NotesValue>("notes")).toEqual({ doc: doc("2"), updated_at: 20, prev: 10 });
  });

  it("two different notes with the same time settle, with a copy of the other one", async () => {
    const s = new Server();
    const a = new Device(s, doc("base"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    a.write(doc("a"), 20);
    b.write(doc("b"), 20);
    for (let i = 0; i < 3; i++) for (const d of [a, b]) await d.sync();
    const before = s.pushes;
    for (const d of [a, b]) await d.sync();
    expect(s.pushes).toBe(before); // used to go back and forth forever
    expect(a.note).toEqual(b.note);
    expect([a.note, ...s.copyDocs()]).toEqual(expect.arrayContaining([doc("a"), doc("b")]));
  });

  it("closing the app between saving the sync state and saving the note undoes nothing", async () => {
    const s = new Server();
    const a = new Device(s, doc("1"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    a.write(doc("1", "2"), 20);
    await a.sync();
    await b.sync();
    // The note on disk is still the old one, under the time of the new one.
    b.write(doc("1"), 20);
    await b.sync();
    await a.sync();
    expect(b.note).toEqual(doc("1", "2")); // the old text used to be uploaded over it
    expect(a.note).toEqual(doc("1", "2"));
  });
});

describe("a backup copy the server refuses (19)", () => {
  async function conflictWithFullBackups() {
    const s = new Server();
    const a = new Device(s, doc("base"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    a.write(doc("base", "a long paragraph"), 20);
    await a.sync();
    b.write(doc("base", "short"), 30);
    s.copyLimit = 0;
    return { s, a, b };
  }

  it("is kept on the device, and the sync goes on", async () => {
    const { s, b } = await conflictWithFullBackups();
    await b.sync();
    expect(b.note).toEqual(doc("base", "short"));
    expect(s.read<NotesValue>("notes").doc).toEqual(doc("base", "short"));
    expect(b.kept).toEqual([{ doc: doc("base", "a long paragraph"), updated_at: 20 }]);
  });

  it("stops before anything is overwritten when the device can't keep it either", async () => {
    const { s, b } = await conflictWithFullBackups();
    const run = syncOnce({
      api: s, token: "t", adk, local: b.data, state: b.state, now: NOW,
      keepCopy: async () => {
        throw new Error("disk full");
      },
    });
    await expect(run).rejects.toThrow("disk full");
    expect(s.read<NotesValue>("notes").doc).toEqual(doc("base", "a long paragraph"));
  });

  it("a lost connection is no refusal: nothing is kept, the whole run is tried again", async () => {
    const { s, b } = await conflictWithFullBackups();
    s.copyLimit = 50;
    s.before = () => {}; // tasks/settings pushes, if any, pass
    const push = s.pushBlob.bind(s);
    s.pushBlob = async (t, body) => {
      if (body.key.startsWith("notes_conflict:")) throw new TypeError("network");
      return push(t, body);
    };
    await expect(b.sync()).rejects.toBeInstanceOf(TypeError);
    expect(b.kept).toEqual([]);
    expect(s.read<NotesValue>("notes").doc).toEqual(doc("base", "a long paragraph"));
  });

  it("a run that has to start over does not write the same backup again", async () => {
    const { s, b } = await conflictWithFullBackups();
    s.copyLimit = 50;
    const push = s.pushBlob.bind(s);
    let fail = 3;
    s.pushBlob = async (t, body) => {
      if (body.key === "notes" && fail-- > 0) throw new TypeError("network");
      return push(t, body);
    };
    const saved: NotesValue[] = [];
    const run = () => syncOnce({ api: s, token: "t", adk, local: b.data, state: b.state, now: NOW, saved });
    for (let i = 0; i < 3; i++) await expect(run()).rejects.toBeInstanceOf(TypeError);
    await run();
    expect(s.copies()).toHaveLength(1);
  });
});

describe("damaged data from the server (24)", () => {
  const BAD_DOCS: unknown[] = [
    { type: "doc", content: [null] },
    { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: ["a"] } }] }] }] },
    "just text",
    { nothing: "like a note" },
  ];

  it("never replaces a good note, sets the damaged one aside and repairs the server", async () => {
    for (const bad of BAD_DOCS) {
      const s = new Server();
      const a = new Device(s, doc("good"), 10);
      await a.sync();
      s.seed("notes", { doc: bad, updated_at: 50 });
      await a.sync();
      expect(a.note).toEqual(doc("good"));
      expect(s.read<NotesValue>("notes").doc).toEqual(doc("good"));
      // newer than the damaged one, so a device that still holds that one takes this
      expect(s.read<NotesValue>("notes").updated_at).toBeGreaterThan(50);
      expect(s.copyDocs()).toEqual([bad]);
      const before = s.pushes;
      await a.sync();
      expect(s.pushes).toBe(before);
    }
  });

  it("a new device without a note of its own starts empty instead of taking it", async () => {
    const s = new Server();
    s.seed("notes", { doc: { type: "doc", content: [null] }, updated_at: 50 });
    const b = new Device(s);
    await b.sync();
    expect(b.note).toBeNull();
    expect(s.copies()).toHaveLength(1);
    // and a device that still has the real note brings it back
    const a = new Device(s, doc("good"), 40);
    await a.sync();
    await b.sync();
    expect(b.note).toEqual(doc("good"));
  });

  it("a note of ours that the repair skipped is kept", async () => {
    const s = new Server();
    const a = new Device(s, doc("v1"), 10);
    await a.sync();
    const b = new Device(s);
    await b.sync();
    b.write(doc("v1", "v2"), 20);
    await b.sync();
    s.seed("notes", { doc: { type: "doc", content: [null] }, updated_at: 30 });
    await a.sync(); // a never saw v2, and repairs with v1
    await b.sync();
    expect([b.note, ...s.copyDocs()]).toContainEqual(doc("v1", "v2"));
  });

  it("a note type this version doesn't know is not damage", async () => {
    const s = new Server();
    const newer = { type: "doc", content: [{ type: "holo", attrs: { any: { thing: 1 } } }] };
    s.seed("notes", { doc: newer, updated_at: 50 });
    const b = new Device(s, doc("older"), 10);
    b.state = { ...b.state, notesBaseUpdatedAt: 10 };
    await b.sync();
    expect(b.note).toEqual(newer);
  });

  it("repairs only what is wrong with a task, and the repair wins", async () => {
    const s = new Server();
    const fine = { ...task("fine"), later: { a: 1 } }; // a field this version doesn't know
    s.seed("tasks", {
      items: [fine, { ...task("bad"), text: { not: "text" }, done: "yes" }, null, "x", { text: "no id" }, { ...task("7"), id: 7 }],
    });
    const a = new Device(s);
    await a.sync();
    expect(a.data.tasks.find((t) => t.id === "fine")).toEqual(fine);
    const bad = a.data.tasks.find((t) => t.id === "bad")!;
    expect(bad.text).toBe("");
    expect(bad.done).toBe(false);
    expect(bad.updated_at).toBeGreaterThan(5); // beats the damaged copy on other devices
    expect(a.data.tasks.map((t) => t.id).sort()).toEqual(["7", "bad", "fine"]);
    const before = s.pushes;
    await a.sync();
    expect(s.pushes).toBe(before);
  });

  it("an empty or foreign blob doesn't stop sync, and local data repairs it", async () => {
    for (const junk of [null, 7, "x", [], {}]) {
      const s = new Server();
      const a = new Device(s, doc("good"), 10, { tasks: [task("t1")] });
      await a.sync();
      for (const key of ["tasks", "settings", "notes", "habits"]) s.seed(key, junk);
      await a.sync();
      expect(a.note).toEqual(doc("good"));
      expect(a.data.tasks.map((t) => t.id)).toEqual(["t1"]);
      expect(a.data.settings.theme).toBe("system");
      const b = new Device(s);
      await b.sync();
      expect(b.note).toEqual(doc("good"));
      expect(b.data.tasks.map((t) => t.id)).toEqual(["t1"]);
      expect(b.data.settings.theme).toBe("system");
      const before = s.pushes;
      await a.sync();
      expect(s.pushes).toBe(before);
    }
  });
});

describe("two devices at the same moment (31, 32)", () => {
  it("both uploading their first note: the second one merges instead of failing", async () => {
    const s = new Server();
    const a = new Device(s, doc("from a"), 10);
    const b = new Device(s, doc("from b"), 20);
    // Everything but the note is there already, and a's note lands just before b's.
    const seeded = new Device(s);
    await seeded.sync();
    s.blobs.delete("notes");
    const push = s.pushBlob.bind(s);
    let raced = false;
    s.pushBlob = async (t, body) => {
      if (body.key === "notes" && !raced) {
        raced = true;
        await a.sync();
      }
      return push(t, body);
    };
    await b.sync();
    expect(b.note).toEqual(doc("from b"));
    expect(s.copyDocs()).toEqual([doc("from a")]);
  });

  it("never reports success when every upload is refused", async () => {
    for (const key of ["tasks", "settings", "notes", "habits"]) {
      const s = new Server();
      const a = new Device(s, doc("x"), 10, { tasks: [task("t1")] });
      s.alwaysConflict = key;
      s.conflictVersion = 0;
      await expect(a.sync(), key).rejects.toBeInstanceOf(SyncBusyError);
    }
  });
});

describe("impossible version numbers (33)", () => {
  const WRONG = [9_000_000_000_000_000, Number.MAX_VALUE, 1.5, -1, NaN, "3", null, {}];

  it("refuses them in the list, and an honest answer works again at once", async () => {
    for (const wrong of WRONG) {
      const s = new Server();
      const a = new Device(s, doc("x"), 10, { tasks: [task("t1")] });
      await a.sync();
      const honest = s.getManifest.bind(s);
      s.getManifest = async () => (await honest()).map((m) => ({ ...m, version: wrong as number }));
      await expect(a.sync(), String(wrong)).rejects.toBeInstanceOf(SyncIntegrityError);
      s.getManifest = honest;
      await a.sync();
      expect(a.state.versions.notes).toBe(1);
    }
  });

  it("refuses them with a blob, after an upload and with a conflict", async () => {
    for (const wrong of WRONG) {
      if (wrong === null) continue; // stands for "not set" in this fake server
      const s = new Server();
      const a = new Device(s, doc("x"), 10, { tasks: [task("t1")] });
      await a.sync();
      s.blobVersion = wrong;
      await expect(a.sync(), `blob ${wrong}`).rejects.toBeInstanceOf(SyncIntegrityError);
      s.blobVersion = undefined;

      a.write(doc("y"), 20);
      s.replyVersion = wrong;
      await expect(a.sync(), `upload ${wrong}`).rejects.toBeInstanceOf(SyncIntegrityError);
      s.replyVersion = undefined;

      s.conflictVersion = wrong;
      s.alwaysConflict = "notes";
      a.write(doc("z"), 30);
      await expect(a.sync(), `conflict ${wrong}`).rejects.toBeInstanceOf(SyncIntegrityError);
      s.conflictVersion = undefined;
      s.alwaysConflict = null;

      await a.sync();
      expect(s.read<NotesValue>("notes").doc).toEqual(doc("z"));
    }
  });

  it("a blob or an upload answered with an older version than we know is refused", async () => {
    const s = new Server();
    const a = new Device(s, doc("x"), 10);
    await a.sync();
    a.write(doc("y"), 20);
    await a.sync();
    s.blobVersion = 1;
    await expect(a.sync()).rejects.toBeInstanceOf(SyncIntegrityError);
    s.blobVersion = undefined;
    a.write(doc("z"), 30);
    s.replyVersion = 2;
    await expect(a.sync()).rejects.toBeInstanceOf(SyncIntegrityError);
  });

  it("a device that an earlier version left stuck recovers by itself", async () => {
    const s = new Server();
    const a = new Device(s, doc("x"), 10);
    await a.sync();
    a.state.versions.notes = 9_000_000_000_000_000;
    await a.sync();
    expect(a.state.versions.notes).toBe(1);
  });

  it("accepts a big honest jump after a long time away", async () => {
    const s = new Server();
    const a = new Device(s, doc("x"), 10);
    await a.sync();
    s.blobs.get("notes")!.version = 400_000;
    await a.sync();
    expect(a.state.versions.notes).toBe(400_000);
  });
});

describe("blobs from before v0.2.19 (63)", () => {
  it("are stored again in the new format, once", async () => {
    const s = new Server();
    s.seedOldFormat("tasks", { items: [task("t1")] });
    s.seedOldFormat("settings", { ...SETTINGS, updated_at: 3 });
    s.seedOldFormat("notes", { doc: doc("old"), updated_at: 10 });
    s.seedOldFormat("habits", { items: [] });
    const a = new Device(s);
    await a.sync();
    expect(a.note).toEqual(doc("old"));
    expect(a.data.tasks.map((t) => t.id)).toEqual(["t1"]);
    for (const key of ["tasks", "settings", "notes", "habits"]) expect(s.isOldFormat(key), key).toBe(false);
    expect(s.read<NotesValue>("notes")).toEqual({ doc: doc("old"), updated_at: 10 });
    const before = s.pushes;
    await a.sync();
    expect(s.pushes).toBe(before);
  });
});
