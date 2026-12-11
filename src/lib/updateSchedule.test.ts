import { describe, expect, it } from "vitest";
import { CHECK_EVERY_MS, TICK_MS, WAKE_GAP_MS, checkReason, showUpdatePopup, timerBusy } from "./updateSchedule";

const H = 60 * 60 * 1000;
const t0 = 1_765_000_000_000;

describe("when to check for an update", () => {
  it("checks on launch", () => {
    expect(checkReason(t0, null, null)).toBe("launch");
  });

  it("then every 4 hours while the app runs, not in between", () => {
    let lastTick = t0;
    for (let now = t0 + TICK_MS; now < t0 + CHECK_EVERY_MS; now += TICK_MS) {
      expect(checkReason(now, t0, lastTick)).toBeNull();
      lastTick = now;
    }
    expect(checkReason(t0 + 4 * H, t0, t0 + 4 * H - TICK_MS)).toBe("interval");
  });

  it("checks after waking from sleep (a tick that comes far too late)", () => {
    // Checked at t0, slept 40 minutes: the next tick arrives 40 minutes after the last one.
    const lastTick = t0 + 5 * TICK_MS;
    expect(checkReason(lastTick + 40 * 60_000, t0, lastTick)).toBe("wake");
    // A merely sluggish tick (busy machine) is not a wake.
    expect(checkReason(lastTick + TICK_MS + 5_000, t0, lastTick)).toBeNull();
    expect(checkReason(lastTick + WAKE_GAP_MS - 1, t0, lastTick)).toBeNull();
  });
});

describe("the 'ready' popup", () => {
  const ready = { version: "0.2.40", foundAtCheck: 1 };

  it("needs a downloaded update", () => {
    expect(showUpdatePopup(null, null, "set timer")).toBe(false);
    expect(showUpdatePopup(ready, null, "set timer")).toBe(true);
  });

  it("never interrupts a running or paused timer, and shows once it ends", () => {
    expect(timerBusy("focusing")).toBe(true);
    expect(timerBusy("paused")).toBe(true);
    expect(showUpdatePopup(ready, null, "focusing")).toBe(false);
    expect(showUpdatePopup(ready, null, "paused")).toBe(false);
    expect(showUpdatePopup(ready, null, "time's up")).toBe(true);
    expect(showUpdatePopup(ready, null, "set timer")).toBe(true);
  });

  it("'Later' hides it until the next check finds the update again", () => {
    expect(showUpdatePopup(ready, 1, "set timer")).toBe(false);
    expect(showUpdatePopup({ ...ready, foundAtCheck: 2 }, 1, "set timer")).toBe(true);
  });
});
