import { beforeEach, describe, expect, it } from "vitest";
import { closeWhenCalm, FLUSH_MOST_MS, LOOK_MS, SETTLE_MS, unfinished } from "./planGate";

/** Timers by hand: `pass` runs what is due, and lets promises settle in between. */
function clock() {
  let now = 0;
  let jobs: { at: number; fn: () => void }[] = [];
  return {
    later(fn: () => void, ms: number) {
      const job = { at: now + ms, fn };
      jobs.push(job);
      return () => void (jobs = jobs.filter((j) => j !== job));
    },
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = jobs.filter((j) => j.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        jobs = jobs.filter((j) => j !== next);
        next.fn();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
      now = end;
    },
    get waiting() {
      return jobs.length;
    },
  };
}

describe("closeWhenCalm", () => {
  let c: ReturnType<typeof clock>;
  const steps: string[] = [];
  let calm: boolean;
  const start = (flush: () => Promise<unknown> = async () => void steps.push("flush")) =>
    closeWhenCalm({ flush, calm: () => calm, later: c.later, closed: () => void steps.push("closed") });

  beforeEach(() => {
    c = clock();
    steps.length = 0;
    calm = true;
  });

  it("sends a waiting Done first, then closes", async () => {
    start();
    await c.pass(SETTLE_MS - 1);
    expect(steps).toEqual([]);
    await c.pass(1);
    expect(steps).toEqual(["flush", "closed"]);
    expect(c.waiting).toBe(0);
  });

  it("does nothing at all when the plan is back at once", async () => {
    const stop = start();
    await c.pass(SETTLE_MS - 1);
    stop();
    await c.pass(60_000);
    expect(steps).toEqual([]);
  });

  it("waits as long as the clock runs or something is half written", async () => {
    calm = false;
    start();
    await c.pass(3 * 60 * 60_000);
    expect(steps).toEqual(["flush"]);
    calm = true;
    await c.pass(LOOK_MS);
    expect(steps).toEqual(["flush", "closed"]);
  });

  it("stays open when the plan comes back while it waits, also during the Done", async () => {
    calm = false;
    const stop = start();
    await c.pass(SETTLE_MS + LOOK_MS);
    stop();
    calm = true;
    await c.pass(60_000);
    expect(steps).toEqual(["flush"]);

    let sent = () => {};
    const stop2 = start(() => new Promise<void>((r) => (sent = r)));
    await c.pass(SETTLE_MS);
    stop2();
    sent();
    await c.pass(60_000);
    expect(steps).toEqual(["flush"]);
  });

  it("a Done that gets no answer, or fails, doesn't keep it open forever", async () => {
    start(() => new Promise(() => {}));
    await c.pass(SETTLE_MS + FLUSH_MOST_MS);
    expect(steps).toEqual(["closed"]);
    steps.length = 0;
    start(() => Promise.reject(new Error("offline")));
    await c.pass(SETTLE_MS);
    expect(steps).toEqual(["closed"]);
  });
});

describe("unfinished", () => {
  /** A page that holds these selectors and fields. */
  const page = (has: string[], fields: string[] = [], focused = true) =>
    ({
      querySelector: (s: string) => (s.split(/,\s*/).some((x) => has.includes(x)) ? {} : null),
      querySelectorAll: () => fields.map((value) => ({ value })),
      hasFocus: () => focused,
    }) as unknown as Document;

  it("is false on a quiet page", () => {
    expect(unfinished(page([]))).toBe(false);
    expect(unfinished(page([], ["", "  "]))).toBe(false);
  });
  it.each(["[data-unfinished]", "dialog[open]", ".today-cal__draft", ".cal-card", "[data-day-compose]", "#dt-add[readonly]", ".habits__add input:not(:placeholder-shown)", ".habit--editing"])("sees %s", (what) => {
    expect(unfinished(page([what]))).toBe(true);
  });
  it("a key or password half typed in Settings", () => {
    expect(unfinished(page([], ["", "abc"]))).toBe(true);
  });
  it("an answer that is being read counts while you're here, not when you left it open", () => {
    expect(unfinished(page(["[data-reading]"]))).toBe(true);
    expect(unfinished(page(["[data-reading]"], [], false))).toBe(false);
  });
});
