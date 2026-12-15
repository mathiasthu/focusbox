import { describe, expect, it } from "vitest";
import { BACKOFF_MS, isPermanent, StepSyncQueue, type StepEntry, type StepSyncDeps } from "./stepSyncQueue";

function setup(initial: unknown = []) {
  const calls: string[] = [];
  const saved: StepEntry[][] = [];
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const logs: string[] = [];
  let fail: unknown = null;
  let n = 0;
  const d: StepSyncDeps = {
    close: async (id, rid) => {
      calls.push(`close ${id} ${rid}`);
      if (fail) throw fail;
    },
    reopen: async (id, rid) => {
      calls.push(`reopen ${id} ${rid}`);
      if (fail) throw fail;
    },
    newRequestId: () => `r${++n}`,
    load: () => initial,
    save: (e) => saved.push(e),
    later: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
    log: (m) => logs.push(m),
  };
  const q = new StepSyncQueue(d);
  return { q, calls, saved, timers, logs, setFail: (e: unknown) => (fail = e) };
}
const last = <T,>(a: T[]): T | undefined => a[a.length - 1];
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("StepSyncQueue", () => {
  it("closes a ticked step and empties the queue", async () => {
    const s = setup();
    s.q.enqueue("t1", true);
    await flush();
    expect(s.calls).toEqual(["close t1 r1"]);
    expect(s.q.size).toBe(0);
    expect(last(s.saved)).toEqual([]);
  });

  it("reopens an unticked step", async () => {
    const s = setup();
    s.q.enqueue("t1", false);
    await flush();
    expect(s.calls).toEqual(["reopen t1 r1"]);
  });

  it("keeps a failed change, retries after a pause with the same request id", async () => {
    const s = setup();
    s.setFail("offline");
    s.q.enqueue("t1", true);
    await flush();
    expect(s.q.size).toBe(1);
    expect(s.timers).toHaveLength(1);
    expect(s.timers[0].ms).toBe(BACKOFF_MS[0]);
    expect(last(s.saved)?.[0].tries).toBe(1);
    s.setFail(null);
    s.timers[0].fn();
    await flush();
    expect(s.calls).toEqual(["close t1 r1", "close t1 r1"]);
    expect(s.q.size).toBe(0);
  });

  it("backs off longer each time", async () => {
    const s = setup();
    s.setFail("offline");
    s.q.enqueue("t1", true);
    await flush();
    s.timers[0].fn();
    await flush();
    expect(s.timers[1].ms).toBe(BACKOFF_MS[1]);
  });

  it("drops a change that can never work", async () => {
    const s = setup();
    s.setFail("http_404");
    s.q.enqueue("t1", true);
    await flush();
    expect(s.q.size).toBe(0);
    expect(s.timers).toHaveLength(0);
    expect(s.logs.some((l) => l.includes("dropped"))).toBe(true);
  });

  it("the latest tick for a step replaces the waiting one", async () => {
    const s = setup();
    s.setFail("offline");
    s.q.enqueue("t1", true);
    await flush();
    s.q.enqueue("t1", false);
    await flush();
    s.setFail(null);
    last(s.timers)!.fn();
    await flush();
    expect(last(s.calls)).toMatch(/^reopen t1/);
    expect(s.q.size).toBe(0);
  });

  it("picks up what was saved before a restart", async () => {
    const s = setup([{ id: "t9", checked: true, requestId: "abc", tries: 2 }, { nope: 1 }]);
    expect(s.q.size).toBe(1);
    s.q.resume();
    await flush();
    expect(s.calls).toEqual(["close t9 abc"]);
  });

  it("sends nothing after stop until resume", async () => {
    const s = setup();
    s.q.stop();
    s.q.resume();
    s.q.stop();
    expect(s.calls).toEqual([]);
  });

  it("classifies errors", () => {
    expect(isPermanent("http_404")).toBe(true);
    expect(isPermanent("bad_request")).toBe(true);
    expect(isPermanent("http_429")).toBe(false);
    expect(isPermanent("offline")).toBe(false);
    expect(isPermanent("auth")).toBe(false);
    expect(isPermanent("no_token")).toBe(false);
  });
});
