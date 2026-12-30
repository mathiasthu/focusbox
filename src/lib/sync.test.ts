import { beforeAll, describe, expect, it, vi } from "vitest";
import { initCrypto, createAccount, encryptBlob } from "./crypto";
import {
  ApiError,
  ConflictError,
  type BlobData,
  type ManifestEntry,
  type PushBody,
  type PushResult,
  type SyncApi,
} from "./api";
import { emptySyncState, syncOnce, SyncIntegrityError, type LocalData, type SyncState } from "./sync";
import { type SyncedTask } from "./syncTypes";
import { deleteHabit, renameHabit, toggleDay, type Habit } from "./habits";

// In-memory server mirroring the real optimistic-concurrency semantics (P1a).
class FakeServer implements SyncApi {
  private blobs = new Map<string, { ciphertext: string; nonce: string; version: number }>();
  private clock = 0;

  async getManifest(): Promise<ManifestEntry[]> {
    return [...this.blobs.entries()].map(([key, b]) => ({
      key,
      version: b.version,
      updated_at: String(b.version),
    }));
  }
  async getBlob(_token: string, key: string): Promise<BlobData> {
    const b = this.blobs.get(key);
    if (!b) throw new ApiError(404, "not found");
    return { key, ciphertext: b.ciphertext, nonce: b.nonce, version: b.version, updated_at: String(b.version) };
  }
  pushes = 0;
  async pushBlob(_token: string, body: PushBody): Promise<PushResult> {
    this.pushes++;
    const base = body.base_version ?? 0;
    const cur = this.blobs.get(body.key);
    if (!cur) {
      if (base !== 0) throw new ConflictError(0);
      this.blobs.set(body.key, { ciphertext: body.ciphertext, nonce: body.nonce, version: 1 });
      return { key: body.key, version: 1 };
    }
    if (base !== cur.version) throw new ConflictError(cur.version);
    cur.version += 1;
    cur.ciphertext = body.ciphertext;
    cur.nonce = body.nonce;
    this.clock++;
    return { key: body.key, version: cur.version };
  }
  async deleteBlob(_token: string, key: string): Promise<void> {
    this.blobs.delete(key);
  }
  keys(): string[] {
    return [...this.blobs.keys()];
  }
}

let adk: Uint8Array;

beforeAll(async () => {
  await initCrypto();
  adk = (await createAccount("sync@test.com", "pw")).session.adk;
});

/** A real notes document. Sync refuses anything that isn't one (see notesDoc.ts). */
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const task = (id: string, over: Partial<SyncedTask> = {}): SyncedTask => ({
  id,
  text: id,
  done: false,
  order: 0,
  updated_at: 1,
  ...over,
});

function device(over: Partial<LocalData> = {}): LocalData {
  return {
    tasks: [],
    habits: [],
    notes: { doc: null, updated_at: 0 },
    settings: { theme: "system", accent: "clay", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell", updated_at: 0 },
    ...over,
  };
}

const NOW = 1_800_000_000_000; // fixed clock, so the skew clamp is deterministic

// The trailing string is the device label the tests read as "which device is syncing".
// It no longer reaches the wire (see PushBody) — kept here purely for readability.
const run = (api: SyncApi, local: LocalData, state: SyncState, _device: string, now = NOW) =>
  syncOnce({ api, token: "t", adk, local, state, now });

describe("sync transport", () => {
  it("takes one round trip for all four reads and one per write, after the manifest", async () => {
    const server = new FakeServer();
    const a = await run(server, device(), emptySyncState(), "A");
    a.local.notes = { doc: doc("phone"), updated_at: 2 };
    a.local.habits = [{ id: "h", name: "Walk", order: 0, created_at: 2, meta_at: 2, updated_at: 2, days: {} }];
    const manifest = server.getManifest.bind(server);
    const get = server.getBlob.bind(server);
    const push = server.pushBlob.bind(server);
    const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 180));
    const writes: [string, number][] = [];
    const reads: string[] = [];
    vi.useFakeTimers();
    try {
      const start = Date.now();
      server.getManifest = async () => {
        await delay();
        return manifest();
      };
      server.getBlob = async (token, key) => {
        reads.push(key);
        await delay();
        return get(token, key);
      };
      server.pushBlob = async (token, body) => {
        await delay();
        writes.push([body.key, Date.now() - start]);
        return push(token, body);
      };
      const send = run(server, a.local, a.state, "A");
      await vi.runAllTimersAsync();
      await send;
      expect(writes).toEqual([["notes", 540], ["habits", 720]]);
      expect(reads.sort()).toEqual(["habits", "notes", "settings", "tasks"]);

      const receive = run(server, device(), emptySyncState(), "B");
      await vi.runAllTimersAsync();
      const b = await receive;
      expect(Date.now() - start).toBe(720 + 360);
      expect(b.local.notes.doc).toEqual(doc("phone"));
      expect(b.local.habits).toEqual(a.local.habits);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reuses a poll's manifest but checks all versions before reading or writing", async () => {
    const server = new FakeServer();
    const a = await run(server, device(), emptySyncState(), "A");
    const manifest = await server.getManifest();
    const list = vi.spyOn(server, "getManifest");
    const read = vi.spyOn(server, "getBlob");
    const write = vi.spyOn(server, "pushBlob");
    const opts = { api: server, token: "t", adk, local: a.local, state: a.state, now: NOW };
    await expect(syncOnce({ ...opts, manifest: manifest.filter((m) => m.key !== "habits") }))
      .rejects.toBeInstanceOf(SyncIntegrityError);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    const b = await syncOnce({ ...opts, manifest });
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(b.local).toEqual(a.local);
  });

  it("reads the note again after a competing upload and keeps both edits", async () => {
    const server = new FakeServer();
    const a = await run(server, device({ notes: { doc: doc("base"), updated_at: 1 } }), emptySyncState(), "A");
    a.local.notes = { doc: doc("mine"), updated_at: 3 };
    const get = vi.spyOn(server, "getBlob");
    const push = server.pushBlob.bind(server);
    server.pushBlob = async (token, body) => {
      if (body.key === "notes" && body.base_version === 1) {
        const other = encryptBlob(JSON.stringify({ doc: doc("other"), updated_at: 2 }), adk, "notes");
        await push(token, { key: "notes", ...other, base_version: 1 });
      }
      return push(token, body);
    };
    const result = await run(server, a.local, a.state, "A");
    expect(get.mock.calls.filter(([, key]) => key === "notes")).toHaveLength(2);
    expect(result.state.versions.notes).toBe(3);
    expect(result.local.notes.doc).toEqual(doc("mine"));
    expect(result.conflicts).toHaveLength(1);
  });

  it("settles all reads before returning an error, even if more than one failed", async () => {
    const server = new FakeServer();
    const a = await run(server, device(), emptySyncState(), "A");
    a.local.notes = { doc: doc("mine"), updated_at: 3 };
    const get = server.getBlob.bind(server);
    const write = vi.spyOn(server, "pushBlob");
    const first = new TypeError("tasks offline");
    let settled = 0;
    server.getBlob = async (token, key) => {
      try {
        if (key === "tasks") throw first;
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (key === "habits") throw new TypeError("habits offline");
        return await get(token, key);
      } finally {
        settled++;
      }
    };
    await expect(run(server, a.local, a.state, "A")).rejects.toBe(first);
    expect(settled).toBe(4);
    expect(write).not.toHaveBeenCalled();
    server.getBlob = get;
    const retry = await run(server, a.local, a.state, "A");
    expect(retry.state.versions.notes).toBe(2);
  });
});

describe("syncOnce orchestration", () => {
  it("propagates a task from device A to device B", async () => {
    const server = new FakeServer();
    await run(server, device({ tasks: [task("t1")] }), emptySyncState(), "A");
    const b = await run(server, device(), emptySyncState(), "B");
    expect(b.local.tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("converges concurrent task edits from two devices", async () => {
    const server = new FakeServer();
    // A creates t1 and syncs
    let a = await run(server, device({ tasks: [task("t1", { updated_at: 1 })] }), emptySyncState(), "A");
    // B syncs (gets t1), then both edit offline
    let b = await run(server, device(), emptySyncState(), "B");
    b.local.tasks = [...b.local.tasks, task("t3", { updated_at: 5 })];
    a.local.tasks = [...a.local.tasks, task("t2", { updated_at: 5 })];
    // B pushes first, then A pushes -> A hits 409, re-pulls, merges, retries
    b = await run(server, b.local, b.state, "B");
    a = await run(server, a.local, a.state, "A");
    // A now has all three; B re-syncs and also has all three
    b = await run(server, b.local, b.state, "B");
    expect(a.local.tasks.map((t) => t.id).sort()).toEqual(["t1", "t2", "t3"]);
    expect(b.local.tasks.map((t) => t.id).sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("a delete tombstone propagates across devices", async () => {
    const server = new FakeServer();
    let a = await run(server, device({ tasks: [task("t1", { updated_at: 1 })] }), emptySyncState(), "A");
    let b = await run(server, device(), emptySyncState(), "B");
    expect(b.local.tasks.find((t) => t.id === "t1")?.deleted).toBeFalsy();
    // A deletes t1 (tombstone) and syncs
    a.local.tasks = [task("t1", { deleted: true, updated_at: 9 })];
    a = await run(server, a.local, a.state, "A");
    // B syncs and sees the tombstone
    b = await run(server, b.local, b.state, "B");
    expect(b.local.tasks.find((t) => t.id === "t1")?.deleted).toBe(true);
  });

  it("settings follow last-write-wins", async () => {
    const server = new FakeServer();
    let a = await run(server, device({ settings: { theme: "dark", accent: "forest", spotifyEnabled: false, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell", updated_at: 10 } }), emptySyncState(), "A");
    await run(server, device({ settings: { theme: "light", accent: "red", spotifyEnabled: true, showTasks: true, menubarTimer: true, chime: false, chimeSound: "bell", updated_at: 20 } }), emptySyncState(), "B");
    a = await run(server, a.local, a.state, "A");
    expect(a.local.settings.accent).toBe("red"); // B's newer write wins
  });

  it("creates a notes conflict-copy when both devices diverge", async () => {
    const server = new FakeServer();
    // A establishes notes baseline
    let a = await run(server, device({ notes: { doc: doc("base"), updated_at: 1 } }), emptySyncState(), "A");
    let b = await run(server, device(), emptySyncState(), "B");
    // both edit notes from the same baseline, divergent docs
    a.local.notes = { doc: doc("A-edit"), updated_at: 10 };
    b.local.notes = { doc: doc("B-edit"), updated_at: 12 };
    a = await run(server, a.local, a.state, "A"); // pushes A-edit (v2)
    b = await run(server, b.local, b.state, "B"); // 409 -> pulls A-edit, both diverged -> conflict copy + B-edit current
    const conflictKeys = server.keys().filter((k) => k.startsWith("notes_conflict:"));
    expect(conflictKeys.length).toBeGreaterThanOrEqual(1);
    // current notes is the newer (B-edit, updated_at 12)
    expect(b.local.notes.doc).toEqual(doc("B-edit"));
  });

  it("normalizes a malformed (NaN) timestamp from a remote blob without poisoning the merge", async () => {
    const server = new FakeServer();
    // device A writes a task with a NaN timestamp (serializes to null on the wire)
    await run(server, device({ tasks: [task("bad", { updated_at: NaN })] }), emptySyncState(), "A");
    const b = await run(server, device({ tasks: [task("good", { updated_at: 5 })] }), emptySyncState(), "B");
    const bad = b.local.tasks.find((t) => t.id === "bad");
    expect(bad).toBeDefined();
    expect(Number.isFinite(bad!.updated_at)).toBe(true); // coerced to a finite number
    expect(b.local.tasks.map((t) => t.id).sort()).toEqual(["bad", "good"]);
  });

  it("server only ever holds ciphertext (zero-knowledge through the engine)", async () => {
    const server = new FakeServer();
    await run(server, device({ tasks: [task("secret-task")] }), emptySyncState(), "A");
    const blob = await server.getBlob("t", "tasks");
    expect(blob.ciphertext).not.toContain("secret-task");
    expect(JSON.stringify(blob)).not.toContain("secret-task");
  });
});

describe("syncOnce habits", () => {
  const D1 = "2026-12-07";
  const D2 = "2026-12-08";
  const habit = (id: string, over: Partial<Habit> = {}): Habit => ({
    id,
    name: id,
    order: 0,
    created_at: 1,
    updated_at: 1,
    meta_at: 1,
    days: {},
    ...over,
  });

  it("round-trips habits from device A to device B, encrypted", async () => {
    const server = new FakeServer();
    const a = await run(server, device({ habits: [toggleDay(habit("gym", { name: "secret-habit" }), D1, 5)] }), emptySyncState(), "A");
    expect(a.state.versions.habits).toBe(1);
    const b = await run(server, device(), emptySyncState(), "B");
    expect(b.local.habits).toEqual(a.local.habits);
    expect(b.local.habits[0].days[D1]).toEqual({ done: true, at: 5 });
    const blob = await server.getBlob("t", "habits");
    expect(JSON.stringify(blob)).not.toContain("secret-habit");
  });

  it("merges two devices' offline changes: ticks on different days and a rename all survive", async () => {
    const server = new FakeServer();
    let a = await run(server, device({ habits: [habit("x", { name: "Gym" })] }), emptySyncState(), "A");
    let b = await run(server, device(), emptySyncState(), "B");
    // both change it offline: A ticks D1 (later), B renames and ticks D2 (earlier)
    a.local.habits = [toggleDay(a.local.habits[0], D1, 30)];
    b.local.habits = [toggleDay(renameHabit(b.local.habits[0], "Lift", 10), D2, 11)];
    b = await run(server, b.local, b.state, "B");
    a = await run(server, a.local, a.state, "A"); // 409 -> re-pull, merge, retry
    b = await run(server, b.local, b.state, "B");
    for (const d of [a, b]) {
      expect(d.local.habits).toHaveLength(1);
      expect(d.local.habits[0].name).toBe("Lift");
      expect(d.local.habits[0].days).toEqual({ [D1]: { done: true, at: 30 }, [D2]: { done: true, at: 11 } });
    }
    expect(JSON.stringify(a.local.habits)).toBe(JSON.stringify(b.local.habits));
  });

  it("a deleted habit propagates as a tombstone, and an unchanged cycle pushes nothing", async () => {
    const server = new FakeServer();
    let a = await run(server, device({ habits: [habit("x"), habit("y", { order: 1 })] }), emptySyncState(), "A");
    let b = await run(server, device(), emptySyncState(), "B");
    a.local.habits = a.local.habits.map((h) => (h.id === "x" ? deleteHabit(h, 9) : h));
    a = await run(server, a.local, a.state, "A");
    b = await run(server, b.local, b.state, "B");
    expect(b.local.habits.find((h) => h.id === "x")).toMatchObject({ deleted: true, days: {} });

    const before = server.pushes;
    a = await run(server, a.local, a.state, "A");
    b = await run(server, b.local, b.state, "B");
    expect(server.pushes).toBe(before); // stable comparison: no re-push every cycle
  });

  it("an absent habits blob on a server that has the other blobs is version 0, not a rollback", async () => {
    // A client that synced before habits existed has no "habits" entry in its persisted
    // versions, and the server's manifest has no "habits" key either.
    const server = new FakeServer();
    const first = await run(server, device({ tasks: [task("t1")] }), emptySyncState(), "A");
    await server.deleteBlob("t", "habits");
    const { habits: _dropped, ...olderVersions } = first.state.versions;
    const older: SyncState = { ...first.state, versions: olderVersions };
    const res = await run(server, device({ tasks: first.local.tasks, habits: [habit("h")] }), older, "A");
    expect(res.state.versions.habits).toBe(1); // established from local, base_version 0
    expect(res.local.habits.map((h) => h.id)).toEqual(["h"]);
  });

  it("a habits blob that moved backwards is still a rollback", async () => {
    const server = new FakeServer();
    const first = await run(server, device({ habits: [habit("h")] }), emptySyncState(), "A");
    await server.deleteBlob("t", "habits");
    await expect(run(server, first.local, first.state, "A")).rejects.toBeInstanceOf(SyncIntegrityError);
  });

  it("clamps far-future remote habit stamps, drops malformed entries, and writes the repair back", async () => {
    const server = new FakeServer();
    const future = NOW + 400 * 24 * 60 * 60 * 1000;
    const poisoned = {
      ...habit("x"),
      updated_at: future,
      meta_at: future,
      created_at: future,
      days: { [D1]: { done: true, at: future } },
    };
    // Another client (skewed clock, older or buggy build) wrote it, plus junk entries
    const raw = { items: [poisoned, { id: "broken" }, null, { name: "no id" }] };
    const { ciphertext, nonce } = encryptBlob(JSON.stringify(raw), adk, "habits");
    await server.pushBlob("t", { key: "habits", ciphertext, nonce, base_version: 0 });
    const b = await run(server, device(), emptySyncState(), "B");
    expect(b.local.habits.map((h) => h.id)).toEqual(["x"]);
    const h = b.local.habits[0];
    expect([h.updated_at, h.meta_at, h.created_at, h.days[D1].at]).toEqual([NOW, NOW, NOW, NOW]);
    // the repaired value was pushed back (version 1 -> 2), and a later reader gets it as-is
    expect(b.state.versions.habits).toBe(2);
    const before = server.pushes;
    const c = await run(server, device(), emptySyncState(), "C");
    expect(c.local.habits).toEqual(b.local.habits);
    expect(server.pushes).toBe(before); // nothing left to repair, so C pushes nothing
  });
});

describe("a phone never writes a theme to the shared settings", () => {
  const phone = (api: SyncApi, local: LocalData, state = emptySyncState()) =>
    syncOnce({ api, token: "t", adk, local, state, now: NOW, preserveRemoteTheme: true });
  const settings = (theme: string, accent: string, updated_at: number) =>
    device({ settings: { ...device().settings, theme, accent, updated_at } });

  it("uses System for the first sync, then leaves other devices' choices intact", async () => {
    const api = new FakeServer();
    const a = await phone(api, settings("light", "blue", 1));
    expect(a.local.settings).toMatchObject({ theme: "system", accent: "blue" });
    await run(api, settings("dark", "blue", 4), emptySyncState(), "desktop");
    const b = await phone(api, settings("light", "teal", 7), a.state);
    expect(b.local.settings).toMatchObject({ theme: "dark", accent: "teal" });
    const pushes = api.pushes;
    await phone(api, settings("light", "teal", 7), b.state);
    expect(api.pushes).toBe(pushes);
    const c = await run(api, device(), emptySyncState(), "second desktop");
    expect(c.local.settings).toMatchObject({ theme: "dark", accent: "teal" });
  });

  it("keeps the newer desktop theme when a concurrent accent write has to retry", async () => {
    const api = new FakeServer();
    const a = await run(api, settings("dark", "clay", 1), emptySyncState(), "desktop");
    const original = api.pushBlob.bind(api);
    let raced = false;
    api.pushBlob = async (token, body) => {
      if (!raced && body.key === "settings") {
        raced = true;
        const fresh = settings("light", "clay", 2).settings;
        const payload = encryptBlob(JSON.stringify(fresh), adk, body.key);
        await original(token, { ...body, ...payload });
      }
      return original(token, body);
    };
    const b = await phone(api, settings("dark", "red", 3), a.state);
    expect(raced).toBe(true);
    expect(b.local.settings).toMatchObject({ theme: "light", accent: "red" });
    const c = await run(api, settings("dark", "moss", 4), emptySyncState(), "desktop");
    expect(c.local.settings).toMatchObject({ theme: "dark", accent: "moss" });
  });
});
