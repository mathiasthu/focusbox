import { beforeAll, describe, expect, it } from "vitest";
import { createAccount, decryptBlob, encryptBlob, initCrypto } from "./crypto";
import {
  discardConflict,
  getConflict,
  listConflicts,
  notesPlainText,
  restoreConflict,
} from "./conflicts";
import { ApiError, ConflictError, type BlobData, type ManifestEntry, type PushBody, type PushResult, type SyncApi } from "./api";
import type { NotesValue } from "./syncTypes";

class FakeApi implements SyncApi {
  blobs = new Map<string, { ciphertext: string; nonce: string; version: number }>();
  constructor(private adk: Uint8Array) {}
  put(key: string, value: NotesValue) {
    const { ciphertext, nonce } = encryptBlob(JSON.stringify(value), this.adk, key);
    this.blobs.set(key, { ciphertext, nonce, version: 1 });
  }
  read(key: string): NotesValue {
    const b = this.blobs.get(key)!;
    return JSON.parse(decryptBlob(b.ciphertext, b.nonce, this.adk, key)) as NotesValue;
  }
  async getManifest(): Promise<ManifestEntry[]> {
    return [...this.blobs.entries()].map(([key, b]) => ({
      key,
      version: b.version,
      updated_at: "2026-01-01T00:00:00Z",
    }));
  }
  async getBlob(_t: string, key: string): Promise<BlobData> {
    const b = this.blobs.get(key);
    if (!b) throw new Error("404");
    return { key, ciphertext: b.ciphertext, nonce: b.nonce, version: b.version, updated_at: "x" };
  }
  async pushBlob(_t: string, body: PushBody): Promise<PushResult> {
    // Faithful to the server's optimistic concurrency: a base_version that doesn't match
    // the current version (including base 0 onto an existing key) is a 409.
    const cur = this.blobs.get(body.key);
    const base = body.base_version ?? 0;
    if ((cur ? cur.version : 0) !== base) throw new ConflictError(cur ? cur.version : 0);
    const version = (cur ? cur.version : 0) + 1;
    this.blobs.set(body.key, { ciphertext: body.ciphertext, nonce: body.nonce, version });
    return { key: body.key, version };
  }
  async deleteBlob(_t: string, key: string): Promise<void> {
    this.blobs.delete(key);
  }
  conflictKeys(): string[] {
    return [...this.blobs.keys()].filter((k) => k.startsWith("notes_conflict:"));
  }
}

/** A real notes document. Sync refuses anything that isn't one (see notesDoc.ts). */
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

let adk: Uint8Array;
beforeAll(async () => {
  await initCrypto();
  adk = (await createAccount("c@b.com", "pw")).session.adk;
});

describe("conflicts", () => {
  it("lists only conflict keys, newest first, reading legacy timestamps from the key", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:devX-2000", { doc: doc("x"), updated_at: 2000 });
    api.put("notes_conflict:devY-3000", { doc: doc("y"), updated_at: 3000 });
    api.put("notes", { doc: doc("real"), updated_at: 9000 });
    const list = await listConflicts(api, "tok");
    expect(list.map((c) => c.key)).toEqual([
      "notes_conflict:devY-3000",
      "notes_conflict:devX-2000",
    ]);
    expect(list[0].updatedAt).toBe(3000);
  });

  it("no longer publishes a device id, and mints opaque keys for new copies", async () => {
    // The old key shape, `notes_conflict:<deviceUUID>-<epochMs>`, handed the server a
    // stable per-device identifier and a millisecond edit timestamp in the clear on every
    // conflict — a per-device activity timeline assembled from key names alone. New keys
    // carry nothing; the display time comes from the manifest's own updated_at.
    const api = new FakeApi(adk);
    api.put("notes_conflict:devX-2000", { doc: doc("x"), updated_at: 2000 });
    const list = await listConflicts(api, "tok");
    expect(list[0]).not.toHaveProperty("deviceId");

    await restoreConflict({
      api,
      token: "tok",
      adk,
      key: "notes_conflict:devX-2000",
      current: { doc: doc("cur"), updated_at: 5000 },
      now: 9000,
    });
    const [backup] = api.conflictKeys();
    expect(backup.startsWith("notes_conflict:")).toBe(true);
    const suffix = backup.slice("notes_conflict:".length);
    // Nothing derived from the device or from when the note was edited. (Asserting on the
    // shape of the random id itself would be flaky — a hex id can contain a long digit run
    // by chance — so assert the absence of the actual values that used to leak.)
    expect(suffix).not.toContain("-");
    expect(suffix).not.toContain("9000"); // the restore's `now`
    expect(suffix).not.toContain("5000"); // the current note's updated_at
    expect(suffix).not.toContain("devX");
  });

  it("refuses a blob the server labelled with a different key", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("c"), updated_at: 1 });
    const original = api.getBlob.bind(api);
    api.getBlob = async (t: string, key: string) => ({ ...(await original(t, key)), key: "notes" });
    await expect(getConflict(api, "tok", adk, "notes_conflict:d-1")).rejects.toThrow(
      /answered .* with blob/,
    );
  });

  it("decrypts a conflict copy", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("hello"), updated_at: 1 });
    const c = await getConflict(api, "tok", adk, "notes_conflict:d-1");
    expect(c.doc).toEqual(doc("hello"));
  });

  it("restore swaps in the copy and backs up the current note", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1000", { doc: doc("fromCopy"), updated_at: 1000 });
    const current: NotesValue = { doc: doc("fromCurrent"), updated_at: 5000 };
    const res = await restoreConflict({
      api,
      token: "tok",
      adk,
      key: "notes_conflict:d-1000",
      current,
      now: 9000,
    });
    expect(res.notes).toEqual({ doc: doc("fromCopy"), updated_at: 9000 });
    // the restored copy is gone; a backup of the current note now exists
    expect(api.blobs.has("notes_conflict:d-1000")).toBe(false);
    const backups = api.conflictKeys();
    expect(backups).toHaveLength(1);
    expect(api.read(backups[0]).doc).toEqual(doc("fromCurrent"));
  });

  it("restore skips the backup when the current note is empty", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("c"), updated_at: 1 });
    const res = await restoreConflict({
      api,
      token: "tok",
      adk,
      key: "notes_conflict:d-1",
      current: { doc: null, updated_at: 0 },
      now: 9000,
    });
    expect(res.notes.doc).toEqual(doc("c"));
    expect(api.conflictKeys()).toHaveLength(0); // nothing backed up, copy deleted
  });

  it("a damaged copy is never handed out or restored, and nothing changes", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: { type: "doc", content: [null] } as never, updated_at: 7 });
    const c = await getConflict(api, "tok", adk, "notes_conflict:d-1");
    expect(c).toEqual({ key: "notes_conflict:d-1", doc: null, updatedAt: 7, damaged: true });
    const restore = restoreConflict({
      api,
      token: "tok",
      adk,
      key: "notes_conflict:d-1",
      current: { doc: doc("mine"), updated_at: 5 },
      now: 9,
    });
    await expect(restore).rejects.toThrow(/damaged/);
    expect(api.conflictKeys()).toEqual(["notes_conflict:d-1"]);
  });

  it("restore works with a full backup list when the device can keep the current note", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("copy"), updated_at: 1 });
    api.pushBlob = async () => {
      throw new ApiError(413, "too many notes backups");
    };
    const opts = { api, token: "tok", adk, key: "notes_conflict:d-1", current: { doc: doc("mine"), updated_at: 5 }, now: 9 };
    await expect(restoreConflict(opts)).rejects.toMatchObject({ status: 413 });
    expect(api.conflictKeys()).toHaveLength(1); // still there to try again
    const kept: NotesValue[] = [];
    const res = await restoreConflict({ ...opts, keepCopy: async (n) => void kept.push(n) });
    expect(res.notes.doc).toEqual(doc("copy"));
    expect(kept).toEqual([{ doc: doc("mine"), updated_at: 5 }]);
  });

  it("a restored note is newer than the one it replaces, whatever the clocks say", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("copy"), updated_at: 1 });
    const res = await restoreConflict({
      api, token: "tok", adk, key: "notes_conflict:d-1", current: { doc: doc("mine"), updated_at: 5000 }, now: 9,
    });
    expect(res.notes.updated_at).toBeGreaterThan(5000);
  });

  it("discard deletes the copy", async () => {
    const api = new FakeApi(adk);
    api.put("notes_conflict:d-1", { doc: doc("c"), updated_at: 1 });
    await discardConflict(api, "tok", "notes_conflict:d-1");
    expect(api.blobs.has("notes_conflict:d-1")).toBe(false);
  });

  it("notesPlainText extracts and truncates text", () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hello world" }] }],
    };
    expect(notesPlainText(doc)).toBe("Hello world");
    expect(notesPlainText(null)).toBe("");
    const long = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(200) }] }],
    };
    expect(notesPlainText(long, 10).length).toBeLessThanOrEqual(11); // 10 + ellipsis
  });
});
