import { describe, expect, it } from "vitest";
import {
  CHECK_EVERY_MS,
  FOCUS_GAP_MS,
  LATER_MS,
  TICK_MS,
  WAKE_GAP_MS,
  checkReason,
  focusCheckDue,
  showUpdatePopup,
  timerBusy,
} from "./updateSchedule";

const MIN = 60 * 1000;
const t0 = 1_765_000_000_000;

describe("when to check for an update", () => {
  it("checks on launch", () => {
    expect(checkReason(t0, null, null)).toBe("launch");
  });

  it("then every 30 minutes while the app runs, not in between", () => {
    expect(CHECK_EVERY_MS).toBe(30 * MIN);
    let lastTick = t0;
    for (let now = t0 + TICK_MS; now < t0 + CHECK_EVERY_MS; now += TICK_MS) {
      expect(checkReason(now, t0, lastTick)).toBeNull();
      lastTick = now;
    }
    expect(checkReason(t0 + 30 * MIN, t0, t0 + 30 * MIN - TICK_MS)).toBe("interval");
  });

  it("checks after waking from sleep (a tick that comes far too late)", () => {
    // Checked at t0, slept 40 minutes: the next tick arrives 40 minutes after the last one.
    const lastTick = t0 + 5 * TICK_MS;
    expect(checkReason(lastTick + 40 * MIN, t0, lastTick)).toBe("wake");
    // A merely sluggish tick (busy machine) is not a wake.
    expect(checkReason(lastTick + TICK_MS + 5_000, t0, lastTick)).toBeNull();
    expect(checkReason(lastTick + WAKE_GAP_MS - 1, t0, lastTick)).toBeNull();
  });

  it("checks when the window comes to the front, at most every 5 minutes", () => {
    expect(focusCheckDue(t0, null)).toBe(true);
    expect(focusCheckDue(t0 + 2 * MIN, t0)).toBe(false);
    expect(focusCheckDue(t0 + FOCUS_GAP_MS - 1, t0)).toBe(false);
    expect(focusCheckDue(t0 + FOCUS_GAP_MS, t0)).toBe(true);
  });
});

describe("the 'available' popup", () => {
  const ready = { version: "0.2.45", foundAt: t0 };

  it("needs a downloaded update", () => {
    expect(showUpdatePopup(null, null, "set timer", t0)).toBe(false);
    expect(showUpdatePopup(ready, null, "set timer", t0)).toBe(true);
  });

  it("never interrupts a running or paused timer, and shows once it ends", () => {
    expect(timerBusy("focusing")).toBe(true);
    expect(timerBusy("paused")).toBe(true);
    expect(showUpdatePopup(ready, null, "focusing", t0)).toBe(false);
    expect(showUpdatePopup(ready, null, "paused", t0)).toBe(false);
    expect(showUpdatePopup(ready, null, "time's up", t0)).toBe(true);
    expect(showUpdatePopup(ready, null, "set timer", t0)).toBe(true);
  });

  it("'Later' hides it for 4 hours for that version", () => {
    const later = { version: "0.2.45", at: t0 };
    expect(showUpdatePopup(ready, later, "set timer", t0 + 30 * MIN)).toBe(false);
    expect(showUpdatePopup(ready, later, "set timer", t0 + LATER_MS - 1)).toBe(false);
    expect(showUpdatePopup(ready, later, "set timer", t0 + LATER_MS)).toBe(true);
  });

  it("a newer version than the one put off shows straight away", () => {
    const later = { version: "0.2.45", at: t0 };
    expect(showUpdatePopup({ version: "0.2.46", foundAt: t0 + MIN }, later, "set timer", t0 + MIN)).toBe(true);
  });
});
