// The desktop half of store.ts, with a stand-in for the Rust side that refuses what the real
// bridge refuses: half an emoji anywhere in the message.
import "./testDomShim";
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ value: {} as Record<string, unknown>, full: false, slow: null as Promise<void> | null }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a?: { patch: Record<string, unknown>; remove: string[] }) => {
    if (cmd === "app_store_read") return structuredClone(disk.value);
    if (cmd !== "app_store_write") return null;
    const text = JSON.stringify(a!.patch);
    if (disk.slow) await disk.slow;
    // JSON.stringify writes a lone half as an escape, and a whole emoji as itself.
    if (/(^|[^\\])(\\\\)*\\ud[89a-f]/.test(text)) throw new Error("unexpected end of hex escape");
    if (disk.full) throw new Error("No space left on device");
    Object.assign(disk.value, JSON.parse(text));
  },
}));

const note = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
let store: typeof import("./store");

beforeEach(async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  Object.assign(disk, { value: {}, full: false, slow: null });
  vi.resetModules();
  store = await import("./store");
});

describe("notes on the desktop", () => {
  it("with half an emoji in them are saved, with the half replaced", async () => {
    const seen: boolean[] = [];
    store.watchSaving((f) => seen.push(f));
    store.saveState({ notesDoc: note("cut here \ud83d") });
    await store.flushState();
    expect(disk.value.notesDoc).toEqual(note("cut here \ufffd"));
    expect(seen).toEqual([false]);
    store.saveState({ notesDoc: note("whole 😀 and typed \\ud83d") }); // left exactly as they are
    await store.flushState();
    expect(disk.value.notesDoc).toEqual(note("whole 😀 and typed \\ud83d"));
  });

  it("a full disk is reported, and a save that failed late never puts an older note back", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: boolean[] = [];
    store.watchSaving((f) => seen.push(f));
    let go!: () => void;
    disk.slow = new Promise((r) => (go = r));
    disk.full = true;
    store.saveState({ notesDoc: note("older") });
    const first = store.flushState();
    store.saveState({ notesDoc: note("newer") });
    go();
    await first;
    expect(seen).toEqual([true]);
    disk.full = false;
    await store.flushState();
    expect(disk.value.notesDoc).toEqual(note("newer"));
    expect(seen).toEqual([true, false]);
    err.mockRestore();
  });

  it("saving on request waits for a save that is under way, and says when the notes aren't stored", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    let go!: () => void;
    disk.slow = new Promise((r) => (go = r));
    store.saveState({ notesDoc: note("on its way") });
    void store.flushState();
    let done: boolean | null = null;
    const second = store.flushState().then((ok) => (done = ok));
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBeNull(); // nothing left to write, but the first one hasn't arrived
    go();
    await second;
    expect([done, disk.value.notesDoc]).toEqual([true, note("on its way")]);
    disk.full = true;
    store.saveState({ notesDoc: note("no room") });
    expect(await store.flushState()).toBe(false);
    disk.full = false;
    expect(await store.flushState()).toBe(true);
    err.mockRestore();
  });

  it("never listen to the browser storage, which is always empty there", () => {
    let calls = 0;
    const stop = store.onOtherTabSaved(() => calls++);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
    expect(calls).toBe(0);
    stop();
  });

  it("that can't be opened are reported, and set aside without losing them", async () => {
    const broken = { type: "doc", content: [null] };
    disk.value = { tasks: [], notesDoc: broken, sync: "kept" };
    const s = await store.loadState();
    expect([s.notesDamaged, s.notesDoc]).toEqual([true, null]);
    await store.setNotesAside();
    expect(disk.value).toMatchObject({ notesDoc: null, sync: "kept", notesAside: [{ notes: broken }] });
    expect((await store.loadState()).notesDamaged).toBeUndefined();
  });

  it("that were set aside can come back, and swap places with what is there now", async () => {
    disk.value = { tasks: [], notesDoc: note("years of notes") };
    await store.setNotesAside();
    const [entry] = await store.notesAside();
    const show = (doc: Record<string, unknown>) => store.saveState({ notesDoc: doc });
    await store.restoreNotesAside(entry.at, note("typed since"), show);
    expect(disk.value.notesDoc).toEqual(note("years of notes"));
    expect((await store.notesAside()).map((n) => n.notes)).toEqual([note("typed since")]);
  });

  it("are saved before the update installs, which on Windows ends the app", async () => {
    const seen: unknown[] = [];
    vi.doMock("./habitsStore", () => ({ flushHabits: async () => {} }));
    vi.doMock("@tauri-apps/plugin-updater", () => ({
      check: async () => ({ version: "9.9.9", download: async () => {}, install: async () => void seen.push(disk.value.notesDoc) }),
    }));
    const { checkAndDownload, restartToApply } = await import("./updater");
    await checkAndDownload();
    store.saveState({ notesDoc: note("last words") });
    await restartToApply();
    expect(seen).toEqual([note("last words")]);
    vi.doUnmock("@tauri-apps/plugin-updater");
    vi.doUnmock("./habitsStore");
  });
});
