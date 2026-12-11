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
  /** "none": no OAuth client yet · "client": not connected · "connected" */
  google: "none" | "client" | "connected";
  googleBuiltinClient: boolean;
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
  googleSetClient(clientId: string, clientSecret: string): Promise<void>;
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
  googleSetClient: (clientId, clientSecret) => invoke("google_set_client", { clientId, clientSecret }),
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
  if (code === "reconnect") return "Google asked to connect again";
  if (code === "not_connected") return "Google Calendar isn't connected";
  if (code.startsWith("bad_request")) return "That request didn't work";
  return "Something went wrong";
}

export function newRequestId(): string {
  return crypto.randomUUID();
}
