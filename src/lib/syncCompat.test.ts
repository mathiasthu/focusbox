/**
 * An app of version 0.2.66 and this one on the same account.
 *
 * People update at different times, so for days one device runs the old code. The old side is
 * the real 0.2.66 merge code (testdata/v0266). It uploads whenever its result differs from the
 * server by a single character and keeps its own copy when two times are equal, so anything
 * this version adds or tidies up could make the two correct each other without end.
 */
import { beforeAll, describe, expect, it } from "vitest";
import sodium from "libsodium-wrappers-sumo";
import { createAccount, decryptBlob, encryptBlob, initCrypto } from "./crypto";
import { ApiError, ConflictError, type BlobData, type ManifestEntry, type PushBody, type PushResult, type SyncApi } from "./api";
import { newHabit, toggleDay } from "./habits";
import { emptySyncState, syncOnce, type LocalData, type SyncState } from "./sync";
import { reconcileTasks, visibleTasks } from "./taskMap";
import { syncOnce as syncOnce0266 } from "./testdata/v0266/sync";
import type { NotesValue } from "./syncTypes";

let adk: Uint8Array;
beforeAll(async () => {
  await initCrypto();
  await sodium.ready;
  adk = (await createAccount("compat@example.com", "pw")).session.adk;
});

type Doc = Record<string, unknown>;
const line = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...lines: string[]): Doc => ({ type: "doc", content: lines.map(line) });

class Server implements SyncApi {
  blobs = new Map<string, { ciphertext: string; nonce: string; version: number }>();
  pushes = 0;
  async getManifest(): Promise<ManifestEntry[]> {
    return [...this.blobs].map(([key, b]) => ({ key, version: b.version, updated_at: "2026-01-01T00:00:00Z" }));
  }
  async getBlob(_t: string, key: string): Promise<BlobData> {
    const b = this.blobs.get(key);
    if (!b) throw new ApiError(404, "not found");
    return { key, ...b, updated_at: "x" };
  }
  async pushBlob(_t: string, body: PushBody): Promise<PushResult> {
    this.pushes++;
    const cur = this.blobs.get(body.key)?.version ?? 0;
    if (cur !== (body.base_version ?? 0)) throw new ConflictError(cur);
    this.blobs.set(body.key, { ciphertext: body.ciphertext, nonce: body.nonce, version: cur + 1 });
    return { key: body.key, version: cur + 1 };
  }
  async deleteBlob(_t: string, key: string): Promise<void> {
    this.blobs.delete(key);
  }
  read<T>(key: string): T {
    const b = this.blobs.get(key)!;
    return JSON.parse(decryptBlob(b.ciphertext, b.nonce, adk, key)) as T;
  }
  copies(): NotesValue[] {
    return [...this.blobs.keys()].filter((k) => k.startsWith("notes_conflict:")).map((k) => this.read<NotesValue>(k));
  }
  seed(key: string, value: unknown, oldFormat = false): void {
    if (!oldFormat) {
      this.blobs.set(key, { ...encryptBlob(JSON.stringify(value), adk, key), version: 1 });
      return;
    }
    const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(JSON.stringify(value), null, null, nonce, adk);
    this.blobs.set(key, { ciphertext: sodium.to_base64(ct), nonce: sodium.to_base64(nonce), version: 1 });
  }
}

type Version = "0.2.66" | "new";
const SETTINGS = { theme: "system", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell" };

/** A device around the merge step, stamping edits the way that version's app does. */
class Device {
  data: LocalData = { tasks: [], habits: [], notes: { doc: null, updated_at: 0 }, settings: { ...SETTINGS, updated_at: 0 } };
  state: SyncState = emptySyncState();
  constructor(
    public name: string,
    public version: Version,
    private server: Server,
    private clock: () => number,
  ) {}
  lines(): string[] {
    const content = (this.data.notes.doc?.content ?? []) as { content: { text: string }[] }[];
    return content.map((p) => p.content[0].text);
  }
  type(text: string): void {
    const at = this.clock();
    const last = this.data.notes.updated_at;
    const stamp = this.version === "new" ? Math.max(at, last + 1) : Math.max(at, last);
    this.data = { ...this.data, notes: { doc: doc(...this.lines(), text), updated_at: stamp } };
  }
  setTasks(change: (t: ReturnType<typeof visibleTasks>) => ReturnType<typeof visibleTasks>): void {
    this.data = { ...this.data, tasks: reconcileTasks(this.data.tasks, change(visibleTasks(this.data.tasks)), this.clock()) };
  }
  async sync(): Promise<void> {
    const opts = {
      api: this.server,
      token: "t",
      adk,
      // The app hands over the document and its time, nothing else it once received.
      local: { ...this.data, notes: { doc: this.data.notes.doc, updated_at: this.data.notes.updated_at } },
      state: this.state,
      now: this.clock(),
    };
    const res = this.version === "new" ? await syncOnce(opts) : await syncOnce0266(opts);
    const { theme, accent, spotifyEnabled, showTasks, menubarTimer, chime, chimeSound, updated_at } = res.local.settings;
    this.data = {
      ...res.local,
      settings: { theme, accent, spotifyEnabled, showTasks, menubarTimer, chime: chime ?? false, chimeSound: chimeSound ?? "bell", updated_at },
    };
    this.state = JSON.parse(JSON.stringify(res.state));
  }
}

/** Small seeded generator, so a failure can be repeated. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const visible = (d: Device) => ({
  tasks: d.data.tasks.map((t) => ({ ...t, deleted: t.deleted === true })),
  habits: d.data.habits,
  note: d.data.notes.doc,
  noteAt: d.data.notes.updated_at,
  settings: d.data.settings,
});

/** Sync everyone in turn until a full round uploads nothing. */
async function settle(devices: Device[], server: Server): Promise<number> {
  for (let round = 1; round <= 10; round++) {
    const before = server.pushes;
    for (const d of devices) await d.sync();
    if (server.pushes === before) return round;
  }
  throw new Error("still uploading after 10 rounds");
}

const HOUR = 3_600_000;

describe("an app of 0.2.66 and this one on one account", () => {
  const MIXES: Version[][] = [
    ["0.2.66", "new"],
    ["new", "0.2.66"],
    ["new", "0.2.66", "new"],
    ["0.2.66", "new", "0.2.66"],
    ["new", "new", "new"],
  ];

  it("settle after any mix of changes, hold the same data and lose no line of text", async () => {
    for (const mix of MIXES) {
      for (let seed = 1; seed <= 12; seed++) {
        const label = `${mix.join(" + ")}, seed ${seed}`;
        const rnd = random(seed);
        let t = 1_800_000_000_000;
        const server = new Server();
        const devices = mix.map((v, i) => new Device(`${i}`, v, server, () => (t += 1 + Math.floor(rnd() * 5000))));
        const typed: string[] = [];
        for (let step = 0; step < 90; step++) {
          const d = devices[Math.floor(rnd() * devices.length)];
          const what = rnd();
          if (what < 0.3) {
            const text = `d${d.name}s${step}`;
            typed.push(text);
            d.type(text);
          } else if (what < 0.4) {
            d.setTasks((ts) => [...ts, { id: `t${step}`, text: `task ${step}`, done: false }]);
          } else if (what < 0.46) {
            d.setTasks((ts) => ts.map((x, i) => (i === 0 ? { ...x, done: !x.done } : x)));
          } else if (what < 0.5) {
            d.setTasks((ts) => ts.slice(1));
          } else if (what < 0.54) {
            const at = (t += 1);
            d.data = { ...d.data, habits: [...d.data.habits.slice(0, 1).map((h) => toggleDay(h, "2026-12-08", at)), ...d.data.habits.slice(1), newHabit(`h${step}`, step, at)] };
          } else if (what < 0.58) {
            d.data = { ...d.data, settings: { ...d.data.settings, accent: `a${step}`, updated_at: (t += 1) } };
          } else {
            await d.sync();
          }
        }
        await settle(devices, server);
        for (const d of devices) expect(visible(d), label).toEqual(visible(devices[0]));
        const safe = JSON.stringify([devices[0].data.notes.doc, ...server.copies()]);
        for (const text of typed) expect(safe.includes(`"${text}"`), `${label}: ${text}`).toBe(true);
      }
    }
  });

  it("taking turns for a long time makes no backups at all", async () => {
    for (const mix of MIXES) {
      let t = 1_800_000_000_000;
      const server = new Server();
      const devices = mix.map((v, i) => new Device(`${i}`, v, server, () => (t += 1000)));
      const all: string[] = [];
      for (let turn = 0; turn < 80; turn++) {
        const d = devices[turn % devices.length];
        await d.sync();
        for (let k = 0; k < 3; k++) {
          const text = `turn${turn}k${k}`;
          all.push(text);
          d.type(text);
          await d.sync();
          if (turn % 3 === 0) await devices[(turn + 1) % devices.length].sync();
        }
      }
      await settle(devices, server);
      expect(devices[0].lines()).toEqual(all);
      expect(server.copies(), mix.join(" + ")).toEqual([]);
    }
  });

  it("an upload costs the old app one extra one, and then both are quiet", async () => {
    let t = 1_800_000_000_000;
    const server = new Server();
    const old = new Device("old", "0.2.66", server, () => (t += 1000));
    const cur = new Device("new", "new", server, () => (t += 1000));
    old.type("one");
    await settle([old, cur], server);
    cur.type("two");
    await cur.sync();
    expect(server.read<NotesValue>("notes").prev).toBeTypeOf("number");
    await old.sync(); // takes the note
    await old.sync(); // stores it once more, without the field it doesn't know
    await cur.sync();
    const before = server.pushes;
    for (let i = 0; i < 20; i++) {
      await old.sync();
      await cur.sync();
    }
    expect(server.pushes).toBe(before);
    expect(cur.lines()).toEqual(["one", "two"]);
    expect(server.copies()).toEqual([]);
  });

  it("start from what older versions left on the server and settle", async () => {
    for (const mix of MIXES) {
      let t = 1_800_000_000_000;
      const server = new Server();
      const { chime: _c, chimeSound: _s, ...withoutChime } = SETTINGS;
      server.seed(
        "tasks",
        {
          items: [
            { id: "a", text: "no deleted key", done: false, order: 0, updated_at: 10 },
            { id: "b", text: "with it", done: true, order: 1, updated_at: 11, deleted: false },
            { id: "c", text: { broken: true }, done: 1, order: 2, updated_at: 12 },
            { id: "d", text: "future", done: false, order: 3, updated_at: t + 90 * 24 * HOUR },
            { id: "e", text: "extra", done: false, order: 4, updated_at: 13, from_later: [1] },
          ],
        },
        true,
      );
      server.seed("settings", { ...withoutChime, accent: "forest", updated_at: 9 }, true);
      server.seed("notes", { doc: doc("from long ago"), updated_at: 10 }, true);
      const devices = mix.map((v, i) => new Device(`${i}`, v, server, () => (t += 1000)));
      await settle(devices, server);
      for (const d of devices) expect(visible(d), mix.join(" + ")).toEqual(visible(devices[0]));
      const by = new Map(devices[0].data.tasks.map((x) => [x.id, x]));
      expect(by.get("a")).toEqual({ id: "a", text: "no deleted key", done: false, order: 0, updated_at: 10 });
      expect(by.get("c")).toMatchObject({ text: "", done: false });
      expect(by.get("e")).toHaveProperty("from_later", [1]);
      expect(devices[0].data.settings.accent).toBe("forest");
      expect(devices[0].lines()).toEqual(["from long ago"]);
      expect(server.copies()).toEqual([]);
    }
  });

  it("a slow clock on one device loses nothing while both run this version", async () => {
    let t = 1_800_000_000_000;
    const server = new Server();
    const ahead = new Device("ahead", "new", server, () => (t += 1000));
    const behind = new Device("behind", "new", server, () => (t += 1000) - HOUR);
    ahead.type("one");
    await settle([ahead, behind], server);
    behind.type("two"); // its clock says this is an hour older than "one"
    await settle([behind, ahead], server);
    expect(ahead.lines()).toEqual(["one", "two"]);
    ahead.type("three");
    await settle([ahead, behind], server);
    expect(behind.lines()).toEqual(["one", "two", "three"]);
    expect(server.copies()).toEqual([]);
  });

  it("nor when the slow one still runs 0.2.66", async () => {
    let t = 1_800_000_000_000;
    const server = new Server();
    const ahead = new Device("ahead", "new", server, () => (t += 1000));
    const behind = new Device("behind", "0.2.66", server, () => (t += 1000) - HOUR);
    ahead.type("one");
    await settle([ahead, behind], server);
    behind.type("two"); // 0.2.66 gives this the same time as "one"
    await settle([behind, ahead], server);
    expect(ahead.lines()).toEqual(["one", "two"]);
    ahead.type("three");
    await settle([ahead, behind], server);
    expect(behind.lines()).toEqual(["one", "two", "three"]);
  });
});
