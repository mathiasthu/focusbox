// Interface zoom (desktop app only), like Claude's: Settings > General > Zoom, plus
// Cmd/Ctrl + and - to step and Cmd/Ctrl 0 to reset. It scales the whole webview the way
// browser zoom does, so the layout reflows (the left column hides sooner when zoomed in).
// Device-local on purpose: a zoom that suits one screen means nothing on another, and the
// sync server only accepts its fixed blob keys.

export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export const ZOOM_DEFAULT = 1;
const KEY = "focusbox-zoom";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** The browser has its own zoom, so the setting only exists in the desktop app. */
export const zoomSupported = (): boolean => isTauri;

/** The step closest to `v`; anything unreadable is 100%. */
export function normalizeZoom(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return ZOOM_DEFAULT;
  return ZOOM_STEPS.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), ZOOM_DEFAULT);
}

/** One step in or out from `current`, stopping at the ends. */
export function stepZoom(current: number, dir: 1 | -1): number {
  const i = ZOOM_STEPS.indexOf(normalizeZoom(current) as (typeof ZOOM_STEPS)[number]);
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))];
}

export function zoomLabel(z: number): string {
  return `${Math.round(z * 100)}%`;
}

/** Which zoom a key press asks for, or null. Cmd on the Mac, Ctrl elsewhere; "=" is the
 *  unshifted "+" key, so both count as zoom in. */
export function zoomForKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  current: number,
  mac: boolean,
): number | null {
  if ((mac ? !e.metaKey : !e.ctrlKey) || e.altKey) return null;
  if (e.key === "=" || e.key === "+") return stepZoom(current, 1);
  if (e.key === "-" || e.key === "_") return stepZoom(current, -1);
  if (e.key === "0") return ZOOM_DEFAULT;
  return null;
}

export function getStoredZoom(): number {
  try {
    return normalizeZoom(localStorage.getItem(KEY) ?? ZOOM_DEFAULT);
  } catch {
    return ZOOM_DEFAULT;
  }
}

export function storeZoom(z: number): void {
  try {
    if (z === ZOOM_DEFAULT) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(z));
  } catch {
    /* private mode or full: the zoom just won't be remembered */
  }
}

/** Scale this window's webview. No-op in the browser. */
export async function applyZoom(z: number): Promise<void> {
  if (!isTauri) return;
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(normalizeZoom(z));
    // Zoom changes the page width in CSS pixels; make sure layout code that measures the
    // window (the draggable columns) sees it.
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  } catch (e) {
    console.error("Focusbox: could not set the zoom.", e);
  }
}
