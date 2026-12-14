import { describe, expect, it } from "vitest";
import { errorText, GOOGLE_UNAVAILABLE, isRetryable, statusAfterEventsError, type TodayStatus } from "./todayBridge";

const connected: TodayStatus = { todoist: true, claude: true, google: "connected", googleEmail: "you@example.com" };

describe("Google status after a calendar error", () => {
  it("a revoked sign-in turns into Reconnect and forgets the account", () => {
    expect(statusAfterEventsError(connected, "reconnect")).toEqual({ ...connected, google: "reconnect", googleEmail: null });
  });

  it("offline, timeouts and outages keep the connection", () => {
    for (const code of ["offline", "timeout", "rate_limited", "http_502", "auth"]) {
      expect(statusAfterEventsError(connected, code)).toBe(connected);
    }
  });

  it("a missing sign-in shows Connect, but never overrides 'not set up in this build'", () => {
    expect(statusAfterEventsError(connected, "not_connected")?.google).toBe("disconnected");
    const off: TodayStatus = { ...connected, google: "unavailable", googleEmail: null };
    expect(statusAfterEventsError(off, "not_connected")).toBe(off);
    expect(statusAfterEventsError(null, "reconnect")).toBeNull();
  });

  it("explains the codes in plain words", () => {
    expect(errorText("no_client")).toBe(GOOGLE_UNAVAILABLE);
    expect(errorText("reconnect")).toMatch(/Reconnect/);
  });
});

describe("errorText names the service and doesn't blame the connection", () => {
  it("says who couldn't be reached", () => {
    expect(errorText("offline", "Todoist")).toBe("Can't reach Todoist right now");
    expect(errorText("timeout", "Google Calendar")).toBe("Can't reach Google Calendar right now");
    expect(errorText("offline")).not.toMatch(/connection/i);
  });
  it("only network, outage and rate-limit errors retry by themselves", () => {
    for (const c of ["offline", "timeout", "rate_limited", "status", "bad_response"]) expect(isRetryable(c)).toBe(true);
    for (const c of ["auth", "no_token", "reconnect", "not_connected", "no_client", null]) expect(isRetryable(c)).toBe(false);
  });
});
