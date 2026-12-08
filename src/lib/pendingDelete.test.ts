import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPendingDelete, UNDO_DELAY_MS, type PendingItem } from "./pendingDelete";

function setup() {
  const commit = vi.fn<(id: string) => void>();
  const seen: (PendingItem | null)[] = [];
  const ctl = createPendingDelete({ commit, onChange: (p) => seen.push(p) });
  return { commit, seen, ctl };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createPendingDelete", () => {
  it("does not commit at once; commits after 5 seconds", () => {
    const { commit, seen, ctl } = setup();
    ctl.request("a", "Gym");
    expect(commit).not.toHaveBeenCalled();
    expect(ctl.current()).toEqual({ id: "a", name: "Gym" });
    vi.advanceTimersByTime(UNDO_DELAY_MS - 1);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("a");
    expect(ctl.current()).toBeNull();
    expect(seen).toEqual([{ id: "a", name: "Gym" }, null]);
  });

  it("undo cancels it: no commit, ever", () => {
    const { commit, seen, ctl } = setup();
    ctl.request("a", "Gym");
    vi.advanceTimersByTime(2000);
    ctl.undo();
    vi.advanceTimersByTime(60_000);
    expect(commit).not.toHaveBeenCalled();
    expect(seen).toEqual([{ id: "a", name: "Gym" }, null]);
  });

  it("flush (page hiding, unmount) commits immediately and only once", () => {
    const { commit, ctl } = setup();
    ctl.request("a", "Gym");
    ctl.flush();
    expect(commit).toHaveBeenCalledTimes(1);
    ctl.flush();
    vi.advanceTimersByTime(60_000);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flush and undo with nothing pending do nothing", () => {
    const { commit, seen, ctl } = setup();
    ctl.flush();
    ctl.undo();
    expect(commit).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it("a second delete commits the first one at once and starts a fresh countdown", () => {
    const { commit, ctl } = setup();
    ctl.request("a", "Gym");
    vi.advanceTimersByTime(3000);
    ctl.request("b", "Read");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenLastCalledWith("a");
    expect(ctl.current()).toEqual({ id: "b", name: "Read" });
    vi.advanceTimersByTime(4999); // the first timer must not cut the second short
    expect(commit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(commit).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenLastCalledWith("b");
  });

  it("can be used again after an undo", () => {
    const { commit, ctl } = setup();
    ctl.request("a", "Gym");
    ctl.undo();
    ctl.request("a", "Gym");
    vi.advanceTimersByTime(UNDO_DELAY_MS);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});
