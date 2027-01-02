import "./testDomShim";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: unknown }[],
  fail: null as string | null,
  store: {} as Record<string, unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { patch?: Record<string, unknown>; remove?: string[] }) => {
    rust.calls.push({ cmd, args });
    if (rust.fail === cmd) throw "it did not work"; // the bridge rejects with plain text
    if (cmd === "app_store_read") return { ...rust.store };
    if (cmd === "app_store_write") {
      Object.assign(rust.store, args.patch);
      for (const k of args.remove ?? []) delete rust.store[k];
    }
    return null;
  },
}));

async function load(desktop: boolean) {
  vi.resetModules();
  const w = window as unknown as Record<string, unknown>;
  // habitsStore listens for the page being hidden
  w.addEventListener ??= () => {};
  (globalThis as Record<string, unknown>).document ??= { addEventListener: () => {}, visibilityState: "visible" };
  if (desktop) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
  const erase = await import("./eraseDevice");
  const store = await import("./store");
  return { ...erase, saveState: store.saveState };
}

beforeEach(() => {
  localStorage.clear();
  rust.calls = [];
  rust.fail = null;
  rust.store = {};
});

/** Every storage key of the app, as written in its source. */
function keysInSource(): string[] {
  const root = join(__dirname, "..");
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(
    (f) => /\.tsx?$/.test(f) && !/\.test\.|testdata/.test(f),
  );
  const found = new Set<string>();
  for (const f of files) {
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/["'`](focusbox-[a-z0-9-]+)["'`]/g)) found.add(m[1]);
  }
  return [...found].sort();
}

/** Settings and names that say nothing about anyone's work. */
const HARMLESS = [
  "focusbox-accent", "focusbox-ask-note-hidden", "focusbox-chime", "focusbox-chime-sound", "focusbox-circle", "focusbox-column-widths",
  "focusbox-day-style", "focusbox-design", "focusbox-focus-guard", "focusbox-guard-offer", "focusbox-guard-paused-until",
  "focusbox-guard-start-memory", "focusbox-habits-enabled", "focusbox-menubar-timer", "focusbox-phone-habits-enabled", "focusbox-phone-theme", "focusbox-plan-turn", "focusbox-player",
  "focusbox-remind-start-timer", "focusbox-show-tasks", "focusbox-start-prompt-day", "focusbox-sync-notice-away", "focusbox-task-topics",
  "focusbox-tasks-out", "focusbox-tasks-view", "focusbox-theme", "focusbox-today-ask", "focusbox-today-enabled",
  "focusbox-today-model", "focusbox-today-notes", "focusbox-today-tab", "focusbox-today-todoist", "focusbox-toolbar-pins", "focusbox-zoom",
  // not storage: window, channel, event and tray names
  "focusbox-reload", "focusbox-task-panel", "focusbox-tasks", "focusbox-timer",
];
/** Cleared by the sync manager and by eraseNotesAside. */
const OWN = ["focusbox-sync", "focusbox-sync-owner", "focusbox-notes-aside", "focusbox-plan"];

describe("eraseDevice", () => {
  it.each([false, true])("notes set aside: takes this account's and leaves another one's (desktop: %s)", async (desktop) => {
    const entry = (at: number, owner?: string) => ({ at, notes: { type: "doc" }, ...(owner && { owner }) });
    const list = [entry(1, "anna"), entry(2, "ben"), entry(3)];
    const owner = { tag: "anna", stash: {} };
    rust.store = { notesAside: list, syncOwner: owner };
    localStorage.setItem("focusbox-notes-aside", JSON.stringify(list));
    localStorage.setItem("focusbox-sync-owner", JSON.stringify(owner));
    const { eraseDevice } = await load(desktop);
    const left = () => (desktop ? rust.store.notesAside : JSON.parse(localStorage.getItem("focusbox-notes-aside") ?? "null")) ?? null;
    await eraseDevice({ includeKeys: false, allAccounts: false });
    expect(left()).toEqual([entry(2, "ben")]);
    await eraseDevice({ includeKeys: false, allAccounts: true }); // the account was deleted
    expect(left()).toBeNull();
  });

  it("knows every storage key: a new one has to be sorted into erased or harmless", async () => {
    const { ERASED_LOCAL_KEYS } = await load(false);
    const known = new Set([...ERASED_LOCAL_KEYS, ...HARMLESS, ...OWN]);
    expect(keysInSource().filter((k) => !known.has(k))).toEqual([]);
  });

  it("removes tasks, notes, habits and every cached copy in the browser, and keeps the settings", async () => {
    const { eraseDevice, ERASED_LOCAL_KEYS, saveState } = await load(false);
    for (const k of ERASED_LOCAL_KEYS) localStorage.setItem(k, "private");
    localStorage.setItem("focusbox-theme", "dark");
    const owner = JSON.stringify({ tag: "anna", stash: {} });
    localStorage.setItem("focusbox-sync-owner", owner);
    saveState({ tasks: [], notesDoc: null }); // still waiting to be written when the erase starts
    await eraseDevice({ includeKeys: false, allAccounts: false });
    await new Promise((r) => setTimeout(r, 600)); // longer than that wait
    for (const k of ERASED_LOCAL_KEYS) expect(localStorage.getItem(k), k).toBeNull();
    expect(localStorage.getItem("focusbox-theme")).toBe("dark");
    expect(localStorage.getItem("focusbox-sync-owner")).toBe(owner);
    expect(rust.calls).toEqual([]);
  });

  it("on the desktop also empties the store and asks Rust for the rest", async () => {
    const { eraseDevice } = await load(true);
    rust.store = { tasks: [1], notesDoc: {}, habits: [1], habitsBackup: "x", focusGuardAllow: { a: 1 }, sync: "s" };
    localStorage.setItem("focusbox-dot-day", "private");
    await eraseDevice({ includeKeys: true, allAccounts: false });
    expect(rust.store).toEqual({ sync: "s" });
    expect(localStorage.getItem("focusbox-dot-day")).toBeNull();
    expect(rust.calls.filter((c) => c.cmd === "erase_device_data")).toEqual([
      { cmd: "erase_device_data", args: { includeKeys: true } },
    ]);
  });

  it("clears the focus stats without touching anything else", async () => {
    const { clearFocusStats } = await load(true);
    rust.store = { tasks: [1] };
    localStorage.setItem("focusbox-dot-day", "private");
    await clearFocusStats();
    expect(rust.calls).toEqual([{ cmd: "erase_device_data", args: { includeKeys: false } }]);
    expect(rust.store).toEqual({ tasks: [1] });
    expect(localStorage.getItem("focusbox-dot-day")).toBe("private");
    rust.fail = "erase_device_data";
    await expect(clearFocusStats()).rejects.toBeTruthy();
  });

  it("rejects when a part fails, after doing the other parts", async () => {
    const { eraseDevice } = await load(true);
    rust.store = { tasks: [1] };
    rust.fail = "app_store_write";
    localStorage.setItem("focusbox-dot-day", "private");
    await expect(eraseDevice({ includeKeys: false, allAccounts: false })).rejects.toThrow(/could not erase/);
    expect(localStorage.getItem("focusbox-dot-day")).toBeNull();
    expect(rust.calls.some((c) => c.cmd === "erase_device_data")).toBe(true);
  });
});
