import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followAppearance, getPhoneMode, getStoredMode, PHONE_QUERY, resolveTheme, storeMode, storePhoneMode, usesPhoneTheme } from "./theme";

// A second window (the detached Tasks panel, the nudge) has no settings state of its own:
// it must keep following macOS and the choices made in the main window.
describe("followAppearance", () => {
  let dark = false;
  let store: Record<string, string> = {};
  let mediaListeners: (() => void)[] = [];
  let storageListeners: ((e: { key: string | null }) => void)[] = [];
  const dataset: Record<string, string> = {};

  beforeEach(() => {
    dark = false;
    store = {};
    mediaListeners = [];
    storageListeners = [];
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null });
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("window", {
      location: { pathname: "/", search: "" },
      matchMedia: () => ({
        get matches() { return dark; },
        addEventListener: (_: string, fn: () => void) => { mediaListeners.push(fn); },
        removeEventListener: (_: string, fn: () => void) => { mediaListeners = mediaListeners.filter(f => f !== fn); },
      }),
      addEventListener: (_: string, fn: (e: { key: string | null }) => void) => { storageListeners.push(fn); },
      removeEventListener: (_: string, fn: (e: { key: string | null }) => void) => {
        storageListeners = storageListeners.filter(f => f !== fn);
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("switches to dark when macOS does and the setting is System", () => {
    followAppearance();
    expect(dataset.theme).toBe("light");
    dark = true;
    mediaListeners.forEach(fn => fn());
    expect(dataset.theme).toBe("dark");
  });

  it("keeps a fixed Light or Dark choice when macOS switches", () => {
    store["focusbox-theme"] = "light";
    followAppearance();
    dark = true;
    mediaListeners.forEach(fn => fn());
    expect(dataset.theme).toBe("light");
  });

  it("picks up a theme or accent changed in the main window", () => {
    followAppearance();
    store["focusbox-theme"] = "dark";
    storageListeners.forEach(fn => fn({ key: "focusbox-theme" }));
    expect(dataset.theme).toBe("dark");
    store["focusbox-accent"] = "teal";
    storageListeners.forEach(fn => fn({ key: "focusbox-accent" }));
    expect(dataset.accent).toBe("teal");
  });

  it("stops following once cleaned up", () => {
    followAppearance()();
    expect(mediaListeners).toHaveLength(0);
    expect(storageListeners).toHaveLength(0);
  });
});

describe("phone theme isolation", () => {
  const values = new Map<string, string>();
  let narrow = true;
  let osDark = true;
  beforeEach(() => {
    narrow = true;
    osDark = true;
    values.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal("window", {
      location: { pathname: "/", search: "" },
      matchMedia: (query: string) => ({ matches: query === PHONE_QUERY ? narrow : osDark }),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("boots on the phone's system appearance even when a different desktop choice is cached", () => {
    storeMode("light");
    expect(usesPhoneTheme()).toBe(true);
    expect(getPhoneMode()).toBe("system");
    expect(resolveTheme(getPhoneMode())).toBe("dark");
    osDark = false;
    expect(resolveTheme(getPhoneMode())).toBe("light");
  });

  it("honors each saved choice across view and system changes", () => {
    storePhoneMode("light");
    storeMode("dark");
    expect(getPhoneMode()).toBe("light");
    expect(getStoredMode()).toBe("dark");
    narrow = false;
    expect(usesPhoneTheme()).toBe(false);
    narrow = true;
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    expect(usesPhoneTheme()).toBe(false);
  });

  it("keeps working when storage is full or the phone key cannot be read", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("storage unavailable"); },
      setItem: () => { throw new Error("storage full"); },
    });
    expect(getPhoneMode()).toBe("system");
    expect(storePhoneMode("light")).toBe(false);
  });

  it("keeps the demo ephemeral", () => {
    window.location.pathname = "/demo";
    storePhoneMode("dark");
    expect(getPhoneMode()).toBe("system");
    expect(values.size).toBe(0);
  });
});
