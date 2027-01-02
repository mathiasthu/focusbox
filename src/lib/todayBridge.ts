// Today view: the calls into Rust (today.rs). Nothing here holds a secret: keys and tokens
// go in once (set*), stay in the Keychain, and only statuses come back.
//
// The "mock" preview build (vite --mode mock, local screenshots only) swaps in canned data
// from todayMock.ts. In every other build MODE is a constant, the branch is dead code and
// the mock never reaches the bundle (`npm run check:csp` and the dist grep in HANDOFF
// confirm it).
import { invoke } from "@tauri-apps/api/core";
import { mendText } from "./cutText";
import { currentPlan, planOpen } from "./plan";
import type { TodayTask } from "./todayRank";
import type { CalEvent } from "./todayCalendar";
import type { ListTask, TaskList, TaskPatch } from "./todoistTasks";
import type { CalendarSource } from "./calendarSources";

export interface TodayStatus {
  todoist: boolean;
  /** The saved keys couldn't be read, so `todoist: false` doesn't mean there is none. */
  todoistUnread?: boolean;
  claude: boolean;
  /**
   * "unavailable": this build has no Google sign-in (no OAuth client compiled in) ·
   * "disconnected" · "connected" · "reconnect": Google signed Focusbox out (revoked, or the
   * weekly expiry of an app in testing mode) and the user has to sign in again.
   */
  google: GoogleState;
  /** The connected account, when known. */
  googleEmail: string | null;
  /**
   * Google editing is granted (the calendar.events scope): events can be created, moved
   * and deleted. False until the user reconnects after the upgrade from read-only. Optional so
   * older fixtures still type-check; a missing value means "no".
   */
  canEdit?: boolean;
  /** iCloud (icloud.rs). "reconnect": Apple refused the saved password. A missing value means no. */
  icloud?: "disconnected" | "connected" | "reconnect";
  icloudEmail?: string | null;
}

/** A calendar new events can go into (calendar_list_writable). */
export interface WritableCalendar {
  id: string;
  name: string;
  primary: boolean;
  source?: CalendarSource;
}

/** One of the user's iCloud calendars, and whether it shows on the day. */
export interface ICloudCalendar {
  id: string;
  name: string;
  shown: boolean;
}

export type GoogleState = "unavailable" | "disconnected" | "connected" | "reconnect";

/** What the Connect button says when this build has no Google sign-in. */
export const GOOGLE_UNAVAILABLE = "Google sign-in isn't set up in this build";

/**
 * The status after an account's calendars failed to load. Only a refused sign-in ("reconnect")
 * or a missing one changes it, and only for that account; offline or an outage keeps "connected".
 */
export function statusAfterEventsError(s: TodayStatus | null, code: string, source: CalendarSource = "google"): TodayStatus | null {
  if (!s) return s;
  if (source === "icloud") {
    if (s.icloud !== "connected" || (code !== "reconnect" && code !== "not_connected")) return s;
    return { ...s, icloud: code === "reconnect" ? "reconnect" : "disconnected", icloudEmail: null };
  }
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

export interface TaskComment {
  id: string;
  content: string;
  postedAt: string;
}

/** One account's events for a day, plus the names of its calendars that could not be read. */
export interface DayEvents {
  events: CalEvent[];
  unread: string[];
}

/** Only edited fields are sent. Empty strings clear location or notes. */
export interface CalendarChanges {
  title?: string;
  location?: string;
  description?: string;
  start?: string;
  end?: string;
  timeZone?: string;
}

export interface TodayBridge {
  comments(id: string): Promise<TaskComment[]>;
  addComment(id: string, content: string, requestId: string): Promise<TaskComment>;
  status(): Promise<TodayStatus>;
  tasks(): Promise<TodayTask[]>;
  closeTask(id: string, requestId: string): Promise<void>;
  /** How many subtasks were created (Ask's "Add as subtasks"). */
  addSubtasks(parentId: string, items: SubtaskIn[]): Promise<number>;
  /** One entry per subtask created, in order: its Todoist id, or null if Todoist sent none. Stops at the first failure. */
  createSubtasks(parentId: string, items: SubtaskIn[]): Promise<(string | null)[]>;
  /** Undo a Done: the task is active again (notes steps: unticked). */
  reopenTask(id: string, requestId: string): Promise<void>;
  claude(model: string, system: string, user: string, schema: object | null, maxTokens: number): Promise<ClaudeReply>;
  events(timeMin: string, timeMax: string, source: CalendarSource): Promise<DayEvents>;
  /** The Tasks tab (todoist_tasks.rs): overdue and next 7 days, plus the projects. */
  listTasks(): Promise<TaskList>;
  /** The new task's id, and whether Todoist found a date in the words. */
  quickAddTask(text: string, requestId: string): Promise<{ id: string; hasDue: boolean }>;
  updateTask(id: string, patch: TaskPatch, requestId: string): Promise<ListTask>;
  deleteTask(id: string, requestId: string): Promise<void>;
  todoistSetToken(token: string): Promise<string>;
  todoistClearToken(): Promise<void>;
  claudeSetKey(key: string): Promise<string>;
  claudeClearKey(): Promise<void>;
  googleConnect(): Promise<string>;
  googleDisconnect(): Promise<void>;
  /** "ok", "auth" (Apple refused it), "bad_email", "not_app_password" (nothing was sent) or
   *  "cancelled". Two empty strings try the saved password again. */
  icloudConnect(email: string, password: string): Promise<string>;
  icloudDisconnect(): Promise<void>;
  icloudCalendars(): Promise<ICloudCalendar[]>;
  icloudShowCalendar(id: string, shown: boolean): Promise<void>;
  /** Returns the new event's id. Times are RFC 3339 with an offset. */
  calendarCreate(calendarId: string, title: string, start: string, end: string, timeZone: string): Promise<string>;
  /** Changes only the times. For a repeating event only that occurrence moves; guests are emailed. */
  calendarMove(calendarId: string, eventId: string, start: string, end: string, timeZone: string): Promise<void>;
  /** Only an acknowledged version can safely be used to undo a drag. */
  calendarUpdate(calendarId: string, eventId: string, etag: string, changes: CalendarChanges, notifyGuests: boolean): Promise<string | null>;
  /** For a repeating event, `eventId` is the occurrence's id: only that one is deleted. */
  calendarDelete(calendarId: string, eventId: string, etag?: string): Promise<void>;
  calendarWritable(): Promise<WritableCalendar[]>;
  /** Opens an event's Google Calendar link in the browser (checked again in Rust). */
  calendarOpen(link: string): Promise<void>;
}

const real: TodayBridge = {
  status: () => invoke<TodayStatus>("today_status"),
  tasks: () => invoke<TodayTask[]>("today_tasks"),
  closeTask: (id, requestId) => invoke("today_close_task", { id, requestId }),
  addSubtasks: (parentId, items) =>
    invoke<(string | null)[]>("today_add_subtasks", { parentId, items }).then((ids) => ids.length),
  createSubtasks: (parentId, items) => invoke<(string | null)[]>("today_add_subtasks", { parentId, items }),
  reopenTask: (id, requestId) => invoke("today_reopen_task", { id, requestId }),
  // Mended: a line stored by an older version can hold half an emoji, and then nothing is sent at all.
  claude: (model, system, user, schema, maxTokens) =>
    invoke<ClaudeReply>("claude_complete", { model, system, user: mendText(user), schema, maxTokens }),
  events: (timeMin, timeMax, source) => invoke<DayEvents>(source === "google" ? "google_events" : "icloud_events", { timeMin, timeMax }),
  comments: (id) => invoke("todoist_task_comments", { id }),
  addComment: (id, content, requestId) => invoke("todoist_task_comment_add", { id, content, requestId }),
  listTasks: () => invoke<TaskList>("todoist_tasks_list"),
  quickAddTask: (text, requestId) => invoke<{ id: string; hasDue: boolean }>("todoist_task_quick_add", { text, requestId }),
  updateTask: (id, patch, requestId) => invoke<ListTask>("todoist_task_update", { id, patch, requestId }),
  deleteTask: (id, requestId) => invoke("todoist_task_delete", { id, requestId }),
  todoistSetToken: (token) => invoke<string>("todoist_set_token", { token }),
  todoistClearToken: () => invoke("todoist_clear_token"),
  claudeSetKey: (key) => invoke<string>("claude_set_key", { key }),
  claudeClearKey: () => invoke("claude_clear_key"),
  googleConnect: () => invoke<string>("google_connect"),
  googleDisconnect: () => invoke("google_disconnect"),
  icloudConnect: (email, password) => invoke<string>("icloud_connect", { email, password }),
  icloudDisconnect: () => invoke("icloud_disconnect"),
  icloudCalendars: () => invoke<ICloudCalendar[]>("icloud_calendars"),
  icloudShowCalendar: (id, shown) => invoke("icloud_show_calendar", { id, shown }),
  calendarCreate: (calendarId, title, start, end, timeZone) =>
    invoke<string>("calendar_create_event", { calendarId, title, start, end, timeZone }),
  calendarMove: (calendarId, eventId, start, end, timeZone) =>
    invoke("calendar_move_event", { calendarId, eventId, start, end, timeZone }),
  calendarUpdate: (calendarId, eventId, etag, changes, notifyGuests) =>
    invoke<string | null>("calendar_update_event", { calendarId, eventId, etag, changes, notifyGuests }),
  calendarDelete: (calendarId, eventId, etag) => invoke("calendar_delete_event", { calendarId, eventId, etag }),
  calendarWritable: () => invoke<WritableCalendar[]>("calendar_list_writable"),
  calendarOpen: (link) => invoke("calendar_open_event", { link }),
};

/** What needs no plan: seeing what is still connected, and taking it away. */
const WITHOUT_PLAN: ReadonlySet<string> = new Set<keyof TodayBridge>([
  "status",
  "todoistClearToken",
  "claudeClearKey",
  "googleDisconnect",
  "icloudDisconnect",
]);

let keptOpen = false;
/** The plan is gone but this window hasn't closed the paid parts yet (usePlanGate): a Done or an
 *  event that was being written can still go out. */
export function keepBridgeOpen(on: boolean): void {
  keptOpen = on;
}

/** A second lock behind the one on the screen, so a part that is forgotten there asks nothing of
 *  Todoist, the calendars or Claude. The plan is looked up at every call. */
function behindPlan(b: TodayBridge): TodayBridge {
  const open = () => keptOpen || planOpen(currentPlan());
  return Object.fromEntries(
    Object.entries(b as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>).map(([name, call]) => [
      name,
      WITHOUT_PLAN.has(name) ? call : (...args: unknown[]) => (open() ? call(...args) : Promise.reject("no_plan")),
    ]),
  ) as unknown as TodayBridge;
}

let bridge: Promise<TodayBridge> | null = null;

export function getBridge(): Promise<TodayBridge> {
  if (!bridge) {
    const bare: Promise<TodayBridge> =
      import.meta.env.MODE === "mock"
        ? import("./todayMock").then((m) => {
            // The preview's two windows share one in-memory Todoist.
            if (window.opener && new URLSearchParams(location.search).get("view") === "tasks") {
              return window.opener.focusboxMockBridge ?? m.mockBridge;
            }
            Object.assign(window, { focusboxMockBridge: m.mockBridge });
            return m.mockBridge;
          })
        : Promise.resolve(real);
    bridge = bare.then(behindPlan);
  }
  return bridge;
}

/** Error codes worth trying again by themselves (network, outage, rate limit). */
export function isRetryable(e: unknown): boolean {
  const code = String(e ?? "");
  return code === "offline" || code === "timeout" || code === "rate_limited" || code === "status" || code === "bad_response";
}

/**
 * A plain-words message for an error code from today.rs. `service` names who couldn't be
 * reached ("Todoist", "Google Calendar", "Claude"); today.rs reports an outage (5xx) and
 * no network the same way, so the text doesn't blame the connection.
 */
export function errorText(e: unknown, service = "the service"): string {
  const code = String(e ?? "");
  if (code === "no_plan") return "This is part of the plan. See Settings, Connections";
  if (service === "iCloud") {
    if (code === "reconnect" || code === "not_connected") return "iCloud signed Focusbox out. Sign in again in Settings, Connections";
    if (code === "forbidden") return "iCloud didn't allow that. Check that this calendar can be edited";
    if (code === "too_many") return "Focusbox can hide up to 15 calendars";
  }
  if (code === "status") return "Focusbox couldn't read its saved keys";
  if (code === "event_changed" || code === "guests_changed") return "This event changed. Check the latest details and try again.";
  if (code === "read_only") return "This event is read-only.";
  if (code === "bad_response") return `${service} sent an answer Focusbox couldn't read`;
  if (code === "no_token") return "Add your Todoist key in Settings";
  if (code === "no_key") return "Add your Claude key in Settings";
  if (code === "auth") return "The saved key was refused. Check it in Settings";
  if (code === "offline" || code === "timeout") return `Can't reach ${service} right now`;
  if (code === "rate_limited") return "Too many requests. Try again in a minute";
  if (code === "reconnect") return "Google signed Focusbox out. Reconnect to see your calendar";
  if (code === "no_client") return GOOGLE_UNAVAILABLE;
  if (code === "not_connected") return "Google Calendar isn't connected";
  if (code === "no_edit_scope") return "To add, move or delete events, reconnect Google";
  if (code === "forbidden") return "Google didn't allow that. Reconnect Google, or check the calendar can be edited";
  if (code === "not_found") return `${service === "iCloud" ? service : "Google Calendar"} couldn't find that calendar`;
  if (code.startsWith("bad_request")) return "That request didn't work";
  return "Something went wrong";
}

/** Says which calendars are missing from the day ("" when none are). */
export function unreadText(names: string[]): string {
  if (!names.length) return "";
  if (names.length > 1) return `Couldn't load ${names.length} of your calendars`;
  return names[0] ? `Couldn't load your calendar "${names[0]}"` : "Couldn't load one of your calendars";
}

/** While Google's sign-in is open in the browser. */
export const CONNECT_WAITING = "Finish signing in in your browser. Closed it? Tap the button again.";
/** Google's page has a tick box for each permission, and one was left empty ("partial"). */
export const CONNECT_BOXES = "Focusbox needs both calendar permissions. Connect again and tick both boxes.";

export function newRequestId(): string {
  return crypto.randomUUID();
}
