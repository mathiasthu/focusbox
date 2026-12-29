import "./testDomShim";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// store.ts reads isDemo() at call time; mock it per-test.
vi.mock("./demo", async (orig) => {
  const real = await orig<typeof import("./demo")>();
  return { ...real, isDemo: vi.fn(() => false) };
});

import {
  flushState,
  knowStoredNotes,
  loadState,
  notesAside,
  onOtherTabSaved,
  readBrowserState,
  restoreNotesAside,
  savePending,
  saveState,
  setNotesAside,
  watchOverwrites,
  watchSaving,
} from "./store";
import * as demo from "./demo";

const LS_KEY = "focusbox-state";

beforeEach(() => {
  localStorage.clear();
  vi.mocked(demo.isDemo).mockReturnValue(false);
});
afterEach(() => localStorage.clear());

describe("store demo branch", () => {
  it("loadState returns curated sample content in demo mode", async () => {
    vi.mocked(demo.isDemo).mockReturnValue(true);
    const s = await loadState();
    expect(s.tasks.length).toBeGreaterThanOrEqual(2);
    expect(s.notesDoc).not.toBeNull();
  });

  it("saveState never touches localStorage in demo mode", async () => {
    vi.mocked(demo.isDemo).mockReturnValue(true);
    const spy = vi.spyOn(Storage.prototype, "setItem");
    saveState({ tasks: [] });
    // flush is debounced; advance time
    await new Promise((r) => setTimeout(r, 600));
    expect(spy).not.toHaveBeenCalled();
    expect(localStorage.getItem(LS_KEY)).toBeNull();
    spy.mockRestore();
  });

  it("non-demo browser path still persists to localStorage", async () => {
    saveState({ tasks: [] });
    await new Promise((r) => setTimeout(r, 600));
    expect(localStorage.getItem(LS_KEY)).not.toBeNull();
  });
});

const note = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const stored = () => JSON.parse(localStorage.getItem(LS_KEY) ?? "null");

describe("notes that can't be opened (web)", () => {
  // One of these used to blank the window at every start.
  const broken = { type: "doc", content: [null] };

  it("are reported and left as they are, and the tasks still load", async () => {
    localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [{ id: "a", text: "t", done: false, order: 0, updated_at: 1 }], notesDoc: broken }));
    const s = await loadState();
    expect(s.notesDamaged).toBe(true);
    expect(s.notesDoc).toBeNull();
    expect(s.tasks.map((t) => t.text)).toEqual(["t"]);
    expect(stored().notesDoc).toEqual(broken);
  });
  it("good notes, no notes and notes from a newer version are not damaged", async () => {
    for (const doc of [note("a"), null, { type: "doc", content: [{ type: "somethingNew" }] }]) {
      localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: doc }));
      const s = await loadState();
      expect(s.notesDamaged).toBeUndefined();
      expect(s.notesDoc).toEqual(doc);
    }
  });
  it("set aside: they move to their own place, a second time beside the first, and the app starts empty", async () => {
    for (const doc of [broken, { type: "doc", content: "worse" }]) {
      localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [{ id: "a", text: "t", done: false, order: 0, updated_at: 1 }], notesDoc: doc }));
      await setNotesAside();
      const s = await loadState();
      expect([s.notesDamaged, s.notesDoc, s.tasks.length]).toEqual([undefined, null, 1]);
    }
    const aside = JSON.parse(localStorage.getItem("focusbox-notes-aside")!);
    expect(aside.map((x: { notes: unknown }) => x.notes)).toEqual([broken, { type: "doc", content: "worse" }]);
  });
  it("a record that isn't one at all can be set aside too, and saving works again", async () => {
    for (const raw of ['{"tasks":[],"notes', "null", '"text"']) {
      localStorage.clear();
      localStorage.setItem(LS_KEY, raw);
      expect((await loadState()).notesDamaged).toBe(true);
      expect(readBrowserState()?.notesDamaged).toBe(true);
      await setNotesAside();
      expect(JSON.parse(localStorage.getItem("focusbox-notes-aside")!)[0].notes).toBe(raw);
      expect((await loadState()).notesDamaged).toBeUndefined();
      saveState({ notesDoc: note("again") });
      await flushState();
      expect(stored().notesDoc).toEqual(note("again"));
    }
  });
  it("set aside with a full storage: refuses, and the notes stay where they were", async () => {
    localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: broken }));
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await expect(setNotesAside()).rejects.toThrow();
    spy.mockRestore();
    expect(stored().notesDoc).toEqual(broken);
  });
});

describe("notes set aside on the recovery screen (web)", () => {
  it("show only for the account they belong to, and are never thrown away for another", async () => {
    const use = (tag: string | null) => localStorage.setItem("focusbox-sync-owner", JSON.stringify({ tag, stash: {} }));
    use("anna");
    saveState({ notesDoc: note("anna's") });
    await setNotesAside();
    use("ben");
    expect(await notesAside()).toEqual([]);
    saveState({ notesDoc: note("ben's") });
    await setNotesAside();
    const [bens] = await notesAside();
    await restoreNotesAside(bens.at, null, () => {});
    use("anna");
    expect((await notesAside()).map((n) => n.notes)).toEqual([note("anna's")]);
    use(null);
    saveState({ notesDoc: note("nobody's yet") });
    await setNotesAside();
    use("anna"); // signed up after that: her own text from before
    expect(await notesAside()).toHaveLength(2);
    localStorage.removeItem("focusbox-sync-owner");
  });
  const show = (doc: Record<string, unknown>) => saveState({ notesDoc: doc });

  it("come back, and what is on the page takes their place", async () => {
    localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: note("years of notes") }));
    await setNotesAside();
    expect(stored().notesDoc).toBeNull();
    const [first] = await notesAside();
    await restoreNotesAside(first.at, note("typed since"), show);
    expect(stored().notesDoc).toEqual(note("years of notes"));
    const [second, ...rest] = await notesAside();
    expect([second.notes, rest]).toEqual([note("typed since"), []]);
    await restoreNotesAside(second.at, { type: "doc", content: [{ type: "paragraph" }] }, show);
    expect(stored().notesDoc).toEqual(note("typed since"));
    expect(await notesAside()).toEqual([]); // an empty page isn't worth keeping
  });

  it("stay there when they can't be opened, or can't be stored as the notes", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const list = [{ at: 1, notes: { type: "doc", content: [null] } }, { at: 2, notes: note("fine") }];
    localStorage.setItem("focusbox-notes-aside", JSON.stringify(list));
    await expect(restoreNotesAside(1, null, show)).rejects.toThrow();
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k === LS_KEY) throw new Error("QuotaExceededError");
      real.call(this, k, v);
    });
    await restoreNotesAside(2, null, show);
    expect(await notesAside()).toEqual(list);
    spy.mockRestore();
    await flushState();
    err.mockRestore();
  });
});

describe("saving when the page goes away (web)", () => {
  it("writes the edit record with the note and drops it on replacement, including a pending edit", async () => {
    saveState({ notesDoc: note("unticked"), noteEdit: { base: "local", at: 2 } });
    saveState({ tasks: [] });
    window.dispatchEvent(new Event("pagehide"));
    expect((await loadState()).noteEdit).toEqual({ base: "local", at: 2 });
    expect(stored().notesDoc).toEqual(note("unticked"));
    for (const pending of [false, true]) {
      if (pending) saveState({ notesDoc: note("typing"), noteEdit: { base: "typing", at: 3 } });
      saveState({ notesDoc: note("incoming") });
      await flushState();
      expect(stored().noteEdit).toBeUndefined();
    }
  });

  it("the last half second is written on pagehide and when another window gets the focus", () => {
    for (const leave of ["pagehide", "blur"]) {
      saveState({ notesDoc: note(leave) });
      expect(savePending("notesDoc")).toBe(true);
      window.dispatchEvent(new Event(leave));
      expect(stored().notesDoc).toEqual(note(leave)); // at once: there is no later while closing
      expect(savePending("notesDoc")).toBe(false);
    }
  });
});

describe("a save that fails", () => {
  it("says so, keeps the newest text for the next try, and says when it is stored after all", async () => {
    const seen: boolean[] = [];
    watchSaving((failing) => seen.push(failing));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    saveState({ notesDoc: note("one") });
    await flushState();
    expect(seen).toEqual([true]);
    saveState({ tasks: [] }); // something else changes: the notes are still waiting
    spy.mockRestore();
    err.mockRestore();
    await flushState();
    expect(seen).toEqual([true, false]);
    expect(stored()).toEqual({ tasks: [], notesDoc: note("one") });
    watchSaving(null);
  });
});

describe("two tabs of the web app", () => {
  it("a tab hears that another one saved, and reads what is stored now", () => {
    let calls = 0;
    localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: note("mine") }));
    const stop = onOtherTabSaved(() => calls++);
    expect(calls).toBe(0);
    const storage = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: note("from the other tab") }));
    storage(LS_KEY);
    storage("focusbox-theme");
    storage(null);
    expect(calls).toBe(2);
    expect(readBrowserState()?.notesDoc).toEqual(note("from the other tab"));
    stop();
    storage(LS_KEY);
    expect(calls).toBe(2);
  });
  it("a save over notes from another tab that were never shown here hands them over first", async () => {
    const lost: unknown[] = [];
    watchOverwrites((doc) => lost.push(doc));
    const save = async (text: string) => {
      saveState({ notesDoc: note(text) });
      await flushState();
    };
    const otherTab = (text: string) => localStorage.setItem(LS_KEY, JSON.stringify({ tasks: [], notesDoc: note(text) }));
    otherTab("start");
    await loadState();
    await save("mine"); // over what was loaded, and over its own
    await save("mine too");
    expect(lost).toEqual([]);
    otherTab("typed in the other tab");
    await save("typed here");
    expect(lost).toEqual([note("typed in the other tab")]);
    otherTab("taken over");
    knowStoredNotes(note("taken over"));
    await save("taken over, and more");
    otherTab("the same");
    await save("the same");
    expect(lost).toHaveLength(1);
    watchOverwrites(null);
  });
  it("a tab that starts listening after another one erased everything hears it at once", () => {
    let calls = 0;
    for (const left of [null, { tasks: [], notesDoc: null }]) {
      if (left) localStorage.setItem(LS_KEY, JSON.stringify(left));
      onOtherTabSaved(() => calls++)();
    }
    expect(calls).toBe(2);
  });
});

import { getStoredMode, storeMode } from "./theme";
import { getStoredAccent, storeAccent } from "./accent";
import { getPlayerVisible, storePlayerVisible } from "./spotify";

describe("appearance prefs in demo mode", () => {
  beforeEach(() => vi.mocked(demo.isDemo).mockReturnValue(true));

  it("storeMode/storeAccent/storePlayerVisible write nothing in demo", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem");
    storeMode("dark");
    storeAccent("red");
    storePlayerVisible(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("getters return defaults in demo (ignore any pre-existing values)", () => {
    localStorage.setItem("focusbox-theme", "dark");
    localStorage.setItem("focusbox-accent", "red");
    localStorage.setItem("focusbox-player", "0");
    expect(getStoredMode()).toBe("system");
    expect(getStoredAccent()).toBe("clay");
    expect(getPlayerVisible()).toBe(true);
  });
});

describe("a page that is about to start again", () => {
  it("writes nothing more, whatever is waiting and whatever comes", async () => {
    vi.resetModules(); // it can't be undone, so a store of its own
    const store = await import("./store");
    localStorage.setItem("focusbox-state", "the next person's");
    store.saveState({ notesDoc: note("old") });
    store.stopSaving();
    store.saveState({ tasks: [] });
    await store.flushState();
    expect(localStorage.getItem("focusbox-state")).toBe("the next person's");
    localStorage.clear();
  });
});
