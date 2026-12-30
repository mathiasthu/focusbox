import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { errorText, getBridge, GOOGLE_UNAVAILABLE, isRetryable, statusAfterEventsError, type TodayStatus } from "./todayBridge";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({ text: "", stopReason: "end_turn" })) }));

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

  it("an iCloud refusal signs out iCloud only, and Google's never touches iCloud", () => {
    const both: TodayStatus = { ...connected, icloud: "connected", icloudEmail: "b@example.com" };
    expect(statusAfterEventsError(both, "reconnect", "icloud")).toEqual({ ...both, icloud: "reconnect", icloudEmail: null });
    expect(statusAfterEventsError(both, "reconnect")).toEqual({ ...both, google: "reconnect", googleEmail: null });
    expect(statusAfterEventsError(both, "offline", "icloud")).toBe(both);
    expect(statusAfterEventsError(connected, "reconnect", "icloud")).toBe(connected);
  });

  it("explains the codes in plain words", () => {
    expect(errorText("no_client")).toBe(GOOGLE_UNAVAILABLE);
    expect(errorText("reconnect")).toMatch(/Reconnect/);
  });
});

describe("a day from two accounts", () => {
  it("asks each account with its own command", async () => {
    vi.mocked(invoke).mockClear();
    const bridge = await getBridge();
    await bridge.events("a", "b", "google");
    await bridge.events("a", "b", "icloud");
    expect(vi.mocked(invoke).mock.calls).toEqual([["google_events", { timeMin: "a", timeMax: "b" }], ["icloud_events", { timeMin: "a", timeMax: "b" }]]);
  });

  it("names iCloud in its own messages, never Google", () => {
    for (const code of ["reconnect", "not_connected", "forbidden", "not_found", "offline", "too_many"]) {
      expect(errorText(code, "iCloud")).toMatch(/iCloud|15 calendars/);
      expect(errorText(code, "iCloud")).not.toMatch(/Google/);
    }
  });
});

describe("a question to Claude", () => {
  it("goes out whole, also with half an emoji that an older version stored in a line", async () => {
    await (await getBridge()).claude("m", "system", "task | Call \uD83D Sam 😀 | -", null, 100);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("claude_complete", expect.objectContaining({ user: "task | Call \uFFFD Sam 😀 | -" }));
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
