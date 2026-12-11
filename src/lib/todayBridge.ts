// Today view: the calls into Rust (today.rs). Nothing here holds a secret: keys and tokens
// go in once (set*), stay in the Keychain, and only statuses come back.
//
// The "mock" preview build (vite --mode mock, local screenshots only) swaps in canned data
// from todayMock.ts. In every other build MODE is a constant, the branch is dead code and
// the mock never reaches the bundle (`npm run check:csp` and the dist grep in HANDOFF
// confirm it).
import { invoke } from "@tauri-apps/api/core";
import type { TodayTask } from "./todayRank";
import type { CalEvent } from "./todayCalendar";

export interface TodayStatus {
  todoist: boolean;
  claude: boolean;
  /**
   * "unavailable": this build has no Google sign-in (no OAuth client compiled in) ·
   * "disconnected" · "connected" · "reconnect": Google signed Focusbox out (revoked, or the
   * weekly expiry of an app in testing mode) and the user has to sign in again.
   */
  google: GoogleState;
  /** The connected account, when known. */
  googleEmail: string | null;
}

export type GoogleState = "unavailable" | "disconnected" | "connected" | "reconnect";

/** What the Connect button says when this build has no Google sign-in. */
export const GOOGLE_UNAVAILABLE = "Google sign-in isn't set up in this build";

/**
 * The status after the calendar failed to load. Only Google refusing the stored sign-in
 * ("reconnect") or a missing one changes it; offline or an outage keeps "connected".
 */
export function statusAfterEventsError(s: TodayStatus | null, code: string): TodayStatus | null {
  if (!s) return s;
  if (code === "reconnect") return { ...s, google: "reconnect", googleEmail: null };
  if (code === "not_connected" && s.google === "connected") return { ...s, google: "disconnected", googleEmail: null };
  return s;
}

export interface ClaudeReply {
  text: string;
  stopReason: string;
}

export interface SubtaskIn {
  content: string;
  minutes: number | null;
  requestId: string;
}

export interface TodayBridge {
  status(): Promise<TodayStatus>;
  tasks(): Promise<TodayTask[]>;
  closeTask(id: string, requestId: string): Promise<void>;
  addSubtasks(parentId: string, items: SubtaskIn[]): Promise<number>;
  claude(model: string, system: string, user: string, schema: object | null, maxTokens: number): Promise<ClaudeReply>;
  events(timeMin: string, timeMax: string): Promise<CalEvent[]>;
  todoistSetToken(token: string): Promise<string>;
  todoistClearToken(): Promise<void>;
  claudeSetKey(key: string): Promise<string>;
  claudeClearKey(): Promise<void>;
  googleConnect(): Promise<string>;
  googleDisconnect(): Promise<void>;
}

const real: TodayBridge = {
  status: () => invoke<TodayStatus>("today_status"),
  tasks: () => invoke<TodayTask[]>("today_tasks"),
  closeTask: (id, requestId) => invoke("today_close_task", { id, requestId }),
  addSubtasks: (parentId, items) => invoke<number>("today_add_subtasks", { parentId, items }),
  claude: (model, system, user, schema, maxTokens) =>
    invoke<ClaudeReply>("claude_complete", { model, system, user, schema, maxTokens }),
  events: (timeMin, timeMax) => invoke<CalEvent[]>("google_events", { timeMin, timeMax }),
  todoistSetToken: (token) => invoke<string>("todoist_set_token", { token }),
  todoistClearToken: () => invoke("todoist_clear_token"),
  claudeSetKey: (key) => invoke<string>("claude_set_key", { key }),
  claudeClearKey: () => invoke("claude_clear_key"),
  googleConnect: () => invoke<string>("google_connect"),
  googleDisconnect: () => invoke("google_disconnect"),
};

let bridge: Promise<TodayBridge> | null = null;

export function getBridge(): Promise<TodayBridge> {
  if (!bridge) {
    bridge =
      import.meta.env.MODE === "mock"
        ? import("./todayMock").then((m) => m.mockBridge)
        : Promise.resolve(real);
  }
  return bridge;
}

/** A plain-words message for an error code from today.rs. */
export function errorText(e: unknown): string {
  const code = String(e ?? "");
  if (code === "no_token") return "Add your Todoist key in Settings";
  if (code === "no_key") return "Add your Claude key in Settings";
  if (code === "auth") return "The saved key was refused. Check it in Settings";
  if (code === "offline" || code === "timeout") return "Can't reach the service. Check your connection";
  if (code === "rate_limited") return "Too many requests. Try again in a minute";
  if (code === "reconnect") return "Google signed Focusbox out. Reconnect to see your calendar";
  if (code === "no_client") return GOOGLE_UNAVAILABLE;
  if (code === "not_connected") return "Google Calendar isn't connected";
  if (code.startsWith("bad_request")) return "That request didn't work";
  return "Something went wrong";
}

export function newRequestId(): string {
  return crypto.randomUUID();
}
