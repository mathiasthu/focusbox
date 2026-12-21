import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followAppearance } from "./theme";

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
