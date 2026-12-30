interface PhoneView {
  filter: "All" | "Open" | "Done";
  habitsOpen: boolean;
  scrollTop: number;
}

interface Guard {
  ready: () => boolean;
  save: () => Promise<boolean>;
}

let guard: Guard | undefined;
let readView: (() => PhoneView | null) | undefined;
let restored: PhoneView | undefined;

export function guardWebReload(current: Guard) {
  guard = current;
  return () => { if (guard === current) guard = undefined; };
}

export function keepPhoneView(read: () => PhoneView | null) {
  readView = read;
  restored = undefined;
  return () => { if (readView === read) readView = undefined; };
}

export function takePhoneView(): PhoneView {
  return restored ?? { filter: "All", habitsOpen: true, scrollTop: 0 };
}

// Same version number can have several web builds. Compare Vite's actual entry files.
function entry(html: string): string | undefined {
  const js = html.match(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  const css = html.match(/<link\b[^>]*\bhref="(\/assets\/index-[\w-]+\.css)"/)?.[1];
  return js && js + (css ?? "");
}

async function readEntry(url: string) {
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 10_000);
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: request.signal });
    return response.ok ? entry(await response.text()) : undefined;
  } finally {
    clearTimeout(timeout);
  }
}

/** Workbox installs the whole shell before taking control. Let it update the cache
 * even during edits, but only switch a running phone once everything is safe. */
export function startWebUpdates() {
  let workers: ServiceWorkerContainer;
  try {
    workers = navigator.serviceWorker;
  } catch {
    return; // Privacy settings can block even reading the service worker container.
  }
  if (!workers) return;
  const current = entry(document.head.innerHTML);
  const previous = window.history.state?.focusboxWebUpdate;
  if (current && previous?.to === current) {
    restored = previous.view;
    try {
      window.history.replaceState({ ...window.history.state, focusboxWebUpdate: undefined }, "");
    } catch { /* Restoration is optional when history is locked. */ }
  }

  let registration: ServiceWorkerRegistration | undefined;
  let updating = false;
  let checking = false;
  let reloading = false;
  let failedBoot = false;
  let pointerDown = false;
  let idleAt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const visible = () => document.visibilityState === "visible" && navigator.onLine !== false;
  function safe() {
    if (!visible() || pointerDown || Date.now() < idleAt) return false;
    if (!guard) return failedBoot && document.getElementById("root")?.childElementCount === 0;
    return guard.ready() && readView?.();
  }

  function retryLater(waitForIdle = false) {
    if (retry || !visible()) return;
    retry = setTimeout(() => {
      retry = undefined;
      if (waitForIdle && !safe()) {
        if (!guard || readView) retryLater(true);
      } else void checkShell();
    }, 2000);
  }

  async function checkShell() {
    const controller = workers.controller;
    if (!current || !visible() || reloading || !controller) return;
    if (checking || controller.state !== "activated") return retryLater();
    checking = true;
    try {
      // /index.html is Workbox's installed copy. A query outside the precache
      // verifies that a stale worker won't take us back to an older deployment.
      const next = await readEntry("/index.html");
      if (!next || next === current || (previous?.from === current && previous.to === next)) return;
      if (!safe()) return retryLater(true);
      if (await readEntry("/index.html?check=" + Date.now()) !== next) return;
      if (!safe() || (guard && !(await guard.save()))) return retryLater(true);
      const view = safe();
      if (!view || workers.controller !== controller) return retryLater();

      // Keep just the list position and a loop guard in this navigation entry.
      // No drafts, account information or writes to the app's persistent store.
      window.history.replaceState({
        ...window.history.state,
        focusboxWebUpdate: { from: current, to: next, view: view === true ? undefined : view },
      }, "");
      reloading = true;
      window.location.reload();
    } catch {
      // Offline, failed save or unavailable history. Retry on the next check.
      reloading = false;
    } finally {
      checking = false;
    }
  }

  async function check() {
    if (!visible() || reloading) return;
    if (updating) return void checkShell();
    updating = true;
    try {
      registration ??= await workers.register("/sw.js", { updateViaCache: "none" });
      if (!registration.installing) await registration.update();
    } catch (error) {
      // Safari may have discarded the registration while the tab slept.
      if (error instanceof DOMException && error.name === "InvalidStateError") registration = undefined;
    } finally {
      updating = false;
      void checkShell();
    }
  }

  // A suspended Safari tab can miss controllerchange altogether.
  workers.addEventListener("controllerchange", checkShell);
  for (const event of ["pageshow", "online", "focus"]) window.addEventListener(event, check);
  document.addEventListener("visibilitychange", check);
  for (const event of ["pointerdown", "pointerup", "pointercancel", "keydown", "input", "scroll"]) {
    window.addEventListener(event, () => {
      if (event.startsWith("pointer")) pointerDown = event === "pointerdown";
      idleAt = Date.now() + 3000;
    }, true);
  }
  window.addEventListener("pagehide", () => { pointerDown = false; });
  window.addEventListener("vite:preloadError", () => {
    failedBoot = !guard && document.getElementById("root")?.childElementCount === 0;
    void check();
  });
  setInterval(check, 5 * 60_000);
  void check();
}
