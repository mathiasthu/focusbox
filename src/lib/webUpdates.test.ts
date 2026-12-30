import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = (hash: string) =>
  '<script type="module" crossorigin src="/assets/index-' + hash + '.js"></script>';
const list = { filter: "Done", habitsOpen: false, scrollTop: 276 } as const;
const settle = () => vi.advanceTimersByTimeAsync(500);

function fixture() {
  const update = vi.fn(async () => {});
  const register = vi.fn(async () => ({ update, installing: null }));
  const workers = Object.assign(new EventTarget(), { register, controller: { state: "activated" } });
  const nav = { serviceWorker: workers, onLine: true };
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible", head: { innerHTML: shell("old") },
    getElementById: () => ({ childElementCount: 0 }),
  });
  const history = {
    state: { other: 42 },
    replaceState(state: { other: number }) { this.state = state; },
  };
  const reload = vi.fn();
  const win = Object.assign(new EventTarget(), { history, location: { reload } });
  const releases = { installed: shell("old"), live: shell("old") };
  const fetch = vi.fn(async (url: string) =>
    new Response(url === "/index.html" ? releases.installed : releases.live));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", nav);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  const ready = vi.fn(() => true);
  const save = vi.fn(async () => true);
  const view = vi.fn((): typeof list | null => list);
  async function start(mounted = true) {
    const api = await import("./webUpdates");
    api.startWebUpdates();
    if (mounted) {
      api.keepPhoneView(view);
      api.guardWebReload({ ready, save });
    }
    await settle();
    return api;
  }
  return { doc, nav, win, workers, register, update, reload, releases, history, ready, save, view, start };
}

describe("web updates", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("checks on launch, Safari restore, focus, reconnect and while visible, without reloading the same build", async () => {
    const f = fixture();
    await f.start();
    expect(f.register).toHaveBeenCalledWith("/sw.js", { updateViaCache: "none" });
    expect(f.update).toHaveBeenCalledTimes(1);
    for (const name of ["pageshow", "focus", "online"]) {
      f.update.mockClear();
      f.win.dispatchEvent(new Event(name));
      await settle();
      expect(f.update).toHaveBeenCalledOnce();
    }
    f.doc.visibilityState = "hidden";
    f.update.mockClear();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.update).not.toHaveBeenCalled();
    f.doc.visibilityState = "visible";
    f.doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(f.update).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.update.mock.calls.length).toBeGreaterThan(1);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("can boot with service workers disabled by browser policy", async () => {
    const f = fixture();
    Object.defineProperty(f.nav, "serviceWorker", { get() { throw new Error("blocked"); } });
    await f.start();
    expect(f.register).not.toHaveBeenCalled();
  });

  it("recovers offline registration and failed checks without throwing away the cached app", async () => {
    const f = fixture();
    f.register.mockRejectedValueOnce(new Error("offline"));
    await f.start();
    f.update.mockRejectedValueOnce(new Error("offline"));
    f.win.dispatchEvent(new Event("online"));
    await settle();
    f.win.dispatchEvent(new Event("focus"));
    await settle();
    expect(f.register).toHaveBeenCalledTimes(2);
    expect(f.update).toHaveBeenCalledTimes(2);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("catches an activation missed in the background and keeps the list position across one reload", async () => {
    const f = fixture();
    await f.start();
    f.releases.installed = f.releases.live = shell("new");
    f.win.dispatchEvent(new Event("pageshow"));
    await settle();
    f.workers.dispatchEvent(new Event("controllerchange"));
    await settle();
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.reload).toHaveBeenCalledOnce();
    expect(f.history.state.other).toBe(42);
    f.doc.head.innerHTML = f.releases.live;
    vi.resetModules();
    const api = await import("./webUpdates");
    api.startWebUpdates();
    expect(api.takePhoneView()).toEqual(list);
    expect(api.takePhoneView()).toEqual(list);
    api.keepPhoneView(f.view);
    api.guardWebReload({ ready: f.ready, save: f.save });
    await settle();
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("does not loop if the same stale document loads again", async () => {
    const f = fixture();
    f.releases.installed = f.releases.live = shell("new");
    await f.start();
    expect(f.reload).toHaveBeenCalledOnce();
    vi.resetModules();
    await f.start();
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("leaves a held swipe alone, then waits for the user to finish scrolling", async () => {
    const f = fixture();
    await f.start();
    f.win.dispatchEvent(new Event("pointerdown"));
    f.releases.installed = f.releases.live = shell("new");
    f.workers.dispatchEvent(new Event("controllerchange"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.reload).not.toHaveBeenCalled();
    f.win.dispatchEvent(new Event("pointercancel"));
    await vi.advanceTimersByTimeAsync(2500);
    f.win.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("waits through a draft, active search, recent typing, a failed save and edits during the save", async () => {
    const f = fixture();
    await f.start();
    f.ready.mockReturnValue(false);
    f.releases.installed = f.releases.live = shell("new");
    f.workers.dispatchEvent(new Event("controllerchange"));
    await settle();
    f.ready.mockReturnValue(true);
    f.view.mockReturnValue(null);
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.save).not.toHaveBeenCalled();
    f.view.mockReturnValue(list);
    f.win.dispatchEvent(new Event("keydown"));
    f.win.dispatchEvent(new Event("focus"));
    await settle();
    expect(f.save).not.toHaveBeenCalled();
    f.save.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.save).toHaveBeenCalled();
    expect(f.reload).not.toHaveBeenCalled();
    f.save.mockImplementationOnce(async () => { f.ready.mockReturnValue(false); return true; });
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.reload).not.toHaveBeenCalled();
    f.ready.mockReturnValue(true);
    f.save.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("waits for activation, and rechecks the controller and foreground state after a save", async () => {
    const f = fixture();
    f.workers.controller.state = "activating";
    f.releases.installed = f.releases.live = shell("new");
    await f.start();
    expect(f.reload).not.toHaveBeenCalled();
    f.workers.controller.state = "activated";
    f.save.mockImplementationOnce(async () => {
      f.workers.controller = { state: "activated" };
      return true;
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.reload).not.toHaveBeenCalled();
    f.save.mockImplementationOnce(async () => {
      f.doc.visibilityState = "hidden";
      return true;
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.reload).not.toHaveBeenCalled();
    f.doc.visibilityState = "visible";
    f.doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("never reloads to a stale worker, error page, unconfirmed build or while offline", async () => {
    const f = fixture();
    f.releases.installed = shell("stale");
    await f.start();
    f.releases.installed = f.releases.live = "<html>offline</html>";
    f.win.dispatchEvent(new Event("focus"));
    await settle();
    f.nav.onLine = false;
    f.releases.installed = f.releases.live = shell("new");
    f.win.dispatchEvent(new Event("focus"));
    await settle();
    expect(f.reload).not.toHaveBeenCalled();
    f.nav.onLine = true;
    f.win.dispatchEvent(new Event("online"));
    await settle();
    expect(f.reload).toHaveBeenCalledOnce();
  });

  it("recovers from an interrupted shell read and a refused reload", async () => {
    const f = fixture();
    await f.start();
    f.releases.installed = f.releases.live = shell("next");
    vi.mocked(fetch).mockImplementationOnce((_, options) => new Promise<Response>((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new Error("offline")));
    }));
    f.win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.reload).not.toHaveBeenCalled();
    f.reload.mockImplementationOnce(() => { throw new Error("temporarily unavailable"); });
    f.win.dispatchEvent(new Event("online"));
    await settle();
    expect(f.reload).toHaveBeenCalledOnce();
    f.win.dispatchEvent(new Event("focus"));
    await settle();
    expect(f.reload).toHaveBeenCalledTimes(2);
  });

  it("recovers an initial stale chunk with no app mounted, only after the new worker takes over", async () => {
    const f = fixture();
    await f.start(false);
    f.releases.live = shell("new");
    f.win.dispatchEvent(new Event("vite:preloadError"));
    await settle();
    expect(f.reload).not.toHaveBeenCalled();
    f.releases.installed = shell("new");
    f.workers.dispatchEvent(new Event("controllerchange"));
    await settle();
    expect(f.reload).toHaveBeenCalledOnce();
  });
});
