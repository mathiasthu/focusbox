// Canned data for the local "mock" preview build only (vite build --mode mock), so the
// Today view can be checked headless in a browser without Todoist, Claude or Google.
// Never part of a real build: todayBridge.ts imports this only when MODE === "mock".
// Sentinel for the dist check: FOCUSBOX_TODAY_MOCK_BUILD
import type { GoogleState, TodayBridge, TodayStatus } from "./todayBridge";
import type { TodayTask } from "./todayRank";
import type { CalEvent } from "./todayCalendar";
import type { NudgePayload } from "./focusGuard";

const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
// ?google=0 (not connected), ?google=reconnect, ?google=unavailable (no client in the build).
const googleParam = params.get("google");
// ?fail=N: the first N task and event loads fail as "offline", to see the retry.
let failsLeft = Math.max(0, Number(params.get("fail")) || 0);
function maybeFail(): void {
  if (failsLeft > 0) {
    failsLeft--;
    throw "offline";
  }
}
const initialGoogle: GoogleState =
  googleParam === "0" ? "disconnected" : googleParam === "reconnect" ? "reconnect" : googleParam === "unavailable" ? "unavailable" : "connected";

function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let tasks: TodayTask[] = [
  { id: "m1", content: "Send the slides to Sam", project: "Home", priority: 3, due: day(-1), deadline: null, labels: [], minutes: 5, parentId: null },
  { id: "m2", content: "Write the pricing page copy", project: "Luxvps", priority: 3, due: day(0), deadline: null, labels: [], minutes: 45, parentId: null },
  { id: "m3", content: "Find out which laptop to buy", project: "Home", priority: 2, due: null, deadline: null, labels: [], minutes: null, parentId: null },
  { id: "m4", content: "Record the onboarding video", project: "Momentum Minds", priority: 2, due: day(2), deadline: null, labels: [], minutes: 60, parentId: null },
  { id: "m5", content: "Pay the server invoice", project: "Admin", priority: 2, due: day(1), deadline: null, labels: [], minutes: 10, parentId: null },
  { id: "m6", content: "Clean up the downloads folder", project: "Inbox", priority: 1, due: null, deadline: null, labels: [], minutes: 15, parentId: null },
  { id: "m8", content: "Reply to the accountant", project: "Admin", priority: 3, due: day(0), deadline: day(0), labels: [], minutes: 10, parentId: null },
  { id: "m9", content: "Review the onboarding emails", project: "Momentum Minds", priority: 2, due: day(0), deadline: null, labels: [], minutes: 25, parentId: null },
  { id: "m10", content: "Book the dentist", project: "Home", priority: 1, due: day(-2), deadline: null, labels: [], minutes: 5, parentId: null },
  { id: "m11", content: "Update the server firewall notes", project: "Luxvps", priority: 2, due: day(0), deadline: null, labels: [], minutes: 20, parentId: null },
  { id: "m7", content: "An idea for later", project: "Ideas", priority: 4, due: null, deadline: null, labels: [], minutes: null, parentId: null },
];

function at(h: number, m = 0): string {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

// Built on each call, so a day rollover gets the new day's events (like Google would).
const events = (): CalEvent[] => [
  { id: "e1", title: "Plan the day", start: at(8, 30), end: at(9, 0), allDay: false, calendar: 1 },
  { id: "e2", title: "Deep work", start: at(9, 0), end: at(10, 30), allDay: false, busy: false, calendar: 0 },
  { id: "e3", title: "Breakfast", start: at(10, 30), end: at(11, 30), allDay: false, busy: false, calendar: 2 },
  { id: "e4", title: "Focus block", start: at(12, 0), end: at(18, 0), allDay: false, calendar: 0 },
  { id: "e5", title: "Dentist", start: at(14, 0), end: at(15, 0), allDay: false, calendar: 1 },
  { id: "e6", title: "Dinner", start: at(18, 0), end: at(19, 0), allDay: false, busy: false, calendar: 2 },
  { id: "e7", title: "Focus block", start: at(19, 0), end: at(20, 0), allDay: false, calendar: 0 },
  { id: "e8", title: "Free", start: at(20, 0), end: at(22, 0), allDay: false, busy: false, calendar: 3 },
];

// A placeholder account: this repo is public.
const MOCK_EMAIL = "you@example.com";
const status: TodayStatus = {
  todoist: true,
  claude: true,
  google: initialGoogle,
  googleEmail: initialGoogle === "connected" ? MOCK_EMAIL : null,
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockBridge: TodayBridge = {
  status: async () => ({ ...status }),
  tasks: async () => {
    maybeFail();
    return tasks.map((t) => ({ ...t }));
  },
  closeTask: async (id) => {
    tasks = tasks.filter((t) => t.id !== id);
  },
  addSubtasks: async (_p, items) => items.length,
  claude: async (_model, system) => {
    await wait(300);
    if (system.startsWith("You pick")) {
      return {
        stopReason: "end_turn",
        text: JSON.stringify({
          top: [
            { id: "m1", reason: "Sam is waiting on it · 1 day overdue · 5 min", first_step: "Open the slides and export them as PDF" },
            { id: "m5", reason: "Money due tomorrow · 10 min", first_step: "Open the invoice and pay it" },
            { id: "m2", reason: "Makes money (Luxvps) · due today", first_step: "Open the draft and write the headline" },
            { id: "m4", reason: "Makes money (Momentum Minds) · P2", first_step: "Set up the camera and record the intro" },
            { id: "m3", reason: "Vague task, so start with one step", first_step: "Open three laptop reviews in tabs" },
          ],
        }),
      };
    }
    return {
      stopReason: "end_turn",
      text: JSON.stringify({
        kind: "steps",
        title: "Find out which laptop to buy",
        body: "",
        taskId: "m3",
        minutes: 0,
        steps: [
          { text: "List the 3 specs that matter (battery, weight, price)", minutes: 10 },
          { text: "Compare 3 models on those specs", minutes: 30 },
          { text: "Order the winner", minutes: 10 },
        ],
      }),
    };
  },
  events: async () => {
    maybeFail();
    return status.google === "connected"
      ? events()
      : Promise.reject(status.google === "reconnect" ? "reconnect" : "not_connected");
  },
  todoistSetToken: async () => "ok",
  todoistClearToken: async () => {},
  claudeSetKey: async () => "ok",
  claudeClearKey: async () => {},
  googleConnect: async () => {
    if (status.google === "unavailable") return "no_client";
    await wait(600);
    status.google = "connected";
    status.googleEmail = MOCK_EMAIL;
    return "ok";
  },
  googleDisconnect: async () => {
    status.google = "disconnected";
    status.googleEmail = null;
  },
};

// Canned payloads for the nudge window's start views: /?view=nudge&nudge=pick|start|resume|snooze3
export function mockNudgePayload(which: string | null): NudgePayload | null {
  const base: NudgePayload = {
    kind: "start",
    task: "Send the slides to Sam",
    label: null,
    appName: null,
    domain: null,
    driftCount: 0,
    reasonRequired: false,
    minReasonChars: 10,
    view: "start",
    rows: [],
    firstStep: "Open the deck and export it as PDF",
    snoozeReasonRequired: false,
  };
  switch (which) {
    case "pick":
      return {
        ...base,
        task: "",
        firstStep: null,
        view: "pick",
        rows: ["Send the slides to Sam", "Write the pricing page copy", "Find out which laptop to buy"],
      };
    case "start":
      return base;
    case "resume":
      return { ...base, view: "resume" };
    case "snooze3":
      return { ...base, snoozeReasonRequired: true };
    default:
      return null;
  }
}
