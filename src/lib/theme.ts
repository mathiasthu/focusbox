import { applyAccent, getStoredAccent } from "./accent";
import { isDemo } from "./demo";

export type ThemeMode = "system" | "light" | "dark";

const KEY = "focusbox-theme";
const PHONE_KEY = "focusbox-phone-theme";

// One breakpoint for the first paint, the layout and the sync policy. A phone
// turned sideways can be wider than the compact layout's usual breakpoint.
export const PHONE_QUERY = "(max-width: 700px), (pointer: coarse) and (max-width: 960px) and (max-height: 500px)";

export function usesPhoneTheme(): boolean {
  return typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window) &&
    window.matchMedia?.(PHONE_QUERY).matches === true;
}

function readMode(key: string): ThemeMode {
  if (isDemo()) return "system";
  try {
    const v = localStorage.getItem(key);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function getStoredMode(): ThemeMode {
  return readMode(KEY);
}

// The old shared value may have come from a computer. On first use, follow
// this phone's system appearance until the user picks a mode here.
export function getPhoneMode(): ThemeMode {
  return readMode(PHONE_KEY);
}

export function storePhoneMode(mode: ThemeMode): boolean {
  try {
    if (!isDemo()) localStorage.setItem(PHONE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

export function storeMode(mode: ThemeMode): void {
  if (isDemo()) return;
  localStorage.setItem(KEY, mode);
}

function systemPrefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  return mode === "system" ? (systemPrefersDark() ? "dark" : "light") : mode;
}

/** Set the data-theme attribute the CSS reacts to. */
export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = resolveTheme(mode);
}

/** For a window with no settings state of its own (the detached Tasks panel): apply the
 * stored theme and accent now, then keep following macOS switching light/dark and the
 * choices made in the main window (same-origin storage events). Returns the cleanup.
 * The main window does this from its settings state in App.tsx; the nudge has its own
 * copy for the theme in Nudge.tsx. */
export function followAppearance(): () => void {
  const sync = () => {
    applyTheme(getStoredMode());
    applyAccent(getStoredAccent());
  };
  sync();
  const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
  mql?.addEventListener("change", sync);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === KEY || e.key === "focusbox-accent") sync();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    mql?.removeEventListener("change", sync);
    window.removeEventListener("storage", onStorage);
  };
}
