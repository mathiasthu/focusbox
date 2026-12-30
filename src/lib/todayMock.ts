// Canned data for the local "mock" preview build only (vite build --mode mock), so the
// Today view can be checked headless in a browser without Todoist, Claude or Google.
// Never part of a real build: todayBridge.ts imports this only when MODE === "mock".
// Sentinel for the dist check: FOCUSBOX_TODAY_MOCK_BUILD
import type { GoogleState, TaskComment, TodayBridge, TodayStatus, WritableCalendar } from "./todayBridge";
import { canEditEvent, editedEvent } from "./eventEdit";
import type { TodayTask } from "./todayRank";
import type { CalEvent } from "./todayCalendar";
import type { NudgePayload } from "./focusGuard";
import type { ListTask, TaskPatch } from "./todoistTasks";
import { canEditSource, sourceOf } from "./calendarSources";

const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
// ?google=0 (not connected), ?google=reconnect, ?google=unavailable (no client in the build).
const googleParam = params.get("google");
// ?connect=partial: Google's sign-in comes back with one permission left unticked.
// ?canEdit=0: Google is connected read-only (the reconnect message on the card and on a drag).
const canEditParam = params.get("canEdit") !== "0";
// ?icloud=1 (connected), ?icloud=reconnect, ?icloud=offline (connected, but its events fail),
// ?slow=N: its events take N ms.
const icloudParam = params.get("icloud");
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
const MOCK_CALENDARS: Record<number, { id: string; name: string; canEdit: boolean }> = {
  0: { id: "primary", name: "Personal", canEdit: true },
  1: { id: "work@example.com", name: "Work", canEdit: true },
  2: { id: "family@example.com", name: "Family", canEdit: true },
  3: { id: "holidays@example.com", name: "Holidays", canEdit: false },
  4: { id: "icloud:/1/calendars/home/", name: "Home", canEdit: true },
  5: { id: "icloud:/1/calendars/family/", name: "Family", canEdit: false },
};
const hiddenICloud = new Set<string>();
function ev(e: CalEvent): CalEvent {
  const c = MOCK_CALENDARS[e.calendar];
  return { calendarId: c.id, calendarName: c.name, canEdit: c.canEdit, canMove: true, etag: '"initial"', ...e };
}
// Created, moved and deleted in memory, so the preview shows the whole flow.
const edited = new Map<string, CalEvent>();
let revision = 0;
let updateFails = Math.max(0, Number(params.get("failUpdate")) || 0);
function rememberEdit(event: CalEvent) {
  const etag = '"edit-' + ++revision + '"';
  edited.set(`${event.calendarId}\u0000${event.id}`, { ...event, etag });
  return etag;
}
let created: CalEvent[] = [];
const deleted = new Set<string>();
const events = (): CalEvent[] =>
  [
    ev({ id: "e1", title: "Plan the day", start: at(8, 30), end: at(9, 0), allDay: false, calendar: 1, location: "Home office", description: "Look at the week and pick three things." }),
    ev({ id: "e2", title: "Deep work", start: at(9, 0), end: at(10, 30), allDay: false, busy: false, calendar: 0 }),
    ev({ id: "e3", title: "Breakfast", start: at(10, 30), end: at(11, 30), allDay: false, busy: false, calendar: 2 }),
    ev({ id: "e4", title: "Focus block", start: at(12, 0), end: at(18, 0), allDay: false, calendar: 0 }),
    ev({
      id: "e5_20261215T070000Z",
      title: "Dentist",
      start: at(14, 0),
      end: at(15, 0),
      allDay: false,
      calendar: 1,
      location: "Smile Clinic, 12 Main Street",
      htmlLink: "https://www.google.com/calendar/event?eid=mock",
      description:
        "<p>Bring the <b>insurance card</b>.</p><ul><li>Ask about the crown</li><li>Book the next visit</li></ul>Details: <a href=\"https://example.com\">clinic page</a> &amp; <script>alert(1)</script>",
    }),
    // Moving it asks first (guests get an email).
    ev({ id: "g1", title: "Call with Sam", start: at(16, 0), end: at(16, 30), allDay: false, calendar: 1, guests: 2 }),
    // Someone else's invitation: can't be dragged.
    ev({ id: "i1", title: "Team review", start: at(17, 0), end: at(17, 30), allDay: false, calendar: 1, canMove: false }),
    ev({ id: "d1", title: "Local holiday", start: day(0), end: day(1), allDay: true, calendar: 3 }),
    ev({ id: "e6", title: "Dinner", start: at(18, 0), end: at(19, 0), allDay: false, busy: false, calendar: 2 }),
    ev({ id: "e7", title: "Focus block", start: at(19, 0), end: at(20, 0), allDay: false, calendar: 0 }),
    ev({ id: "e8", title: "Free", start: at(20, 0), end: at(22, 0), allDay: false, busy: false, calendar: 3 }),
    // A calendar the user can only read: no Delete on its card.
    ev({ id: "h1", title: "Office closed for lunch", start: at(11, 30), end: at(12, 0), allDay: false, calendar: 3, description: "Offices are closed." }),
    ev({ id: "icloud:/1/calendars/home/parcel.ics", title: "Pick up the parcel", start: at(11, 30), end: at(12, 0), allDay: false, calendar: 4, location: "Post office" }),
    ev({ id: `icloud:/1/calendars/home/run.ics#_${day(0).replace(/-/g, "")}T000000Z`, title: "Run", start: at(20, 30), end: at(21, 0), allDay: false, calendar: 4 }),
    ev({ id: "icloud:/1/calendars/family/film.ics", title: "Film night", start: at(21, 0), end: at(22, 0), allDay: false, calendar: 5 }),
    ...created,
  ].filter((e) => !deleted.has(`${e.calendarId}\u0000${e.id}`))
    .map(e => edited.get(`${e.calendarId}\u0000${e.id}`) ?? e);

// A placeholder account: this repo is public.
const MOCK_EMAIL = "you@example.com";
const status: TodayStatus = {
  todoist: true,
  claude: true,
  google: initialGoogle,
  googleEmail: initialGoogle === "connected" ? MOCK_EMAIL : null,
  canEdit: initialGoogle === "connected" && canEditParam,
  icloud: icloudParam === "reconnect" ? "reconnect" : icloudParam ? "connected" : "disconnected",
  icloudEmail: icloudParam && icloudParam !== "reconnect" ? MOCK_EMAIL : null,
};
/** The preview's version of `canEditSource`: may this calendar be changed? */
const needEdit = (calendarId: string) => {
  if (!canEditSource(status, sourceOf({ calendarId }))) throw calendarId.startsWith("icloud:") ? "reconnect" : "no_edit_scope";
};

// Tasks tab: in-memory Todoist. Priorities use Todoist's numbers (4 = P1).
const projects = [
  { id: "pr1", name: "Inbox" },
  { id: "pr2", name: "Luxvps" },
  { id: "pr3", name: "Momentum Minds" },
  { id: "pr4", name: "Home" },
  { id: "pr5", name: "Admin" },
];
let nextTaskId = 100;
function lt(id: string, content: string, projectId: string, priority: number, date: string | null, string: string | null = null): ListTask {
  return { id, content, projectId, priority, due: date ? { date, string, recurring: false } : null, parentId: null };
}
let listed: ListTask[] = [
  lt("l1", "Book the dentist", "pr4", 1, day(-4)),
  lt("l2", "Send the slides to Sam", "pr4", 4, `${day(-1)}T10:00:00`),
  lt("l3", "Write the pricing page copy", "pr2", 4, `${day(0)}T09:30:00`),
  lt("l4", "Reply to the accountant", "pr5", 3, day(0)),
  // A title that wraps and a task with a description, to check both in the list.
  lt("l19", "Prepare the quarterly report: collect the numbers and write the summary for the team", "pr1", 4, day(0)),
  { ...lt("l20", "Order printer paper", "pr4", 3, day(0)), description: "The office is nearly out. Two boxes of A4 from the usual shop." },
  lt("l5", "Review the onboarding emails", "pr3", 2, `${day(0)}T15:00:00`),
  lt("l6", "Pay the server invoice", "pr5", 2, day(1)),
  lt("l7", "Record the onboarding video", "pr3", 3, `${day(2)}T11:00:00`),
  lt("l8", "Plan next week", "pr1", 1, day(3)),
  lt("l9", "Renew the domain", "pr2", 4, day(5)),
  // Further out and undated, for the Later and No date views.
  lt("l10", "Move DNS to the new host", "pr2", 1, day(21)),
  lt("l11", "File the yearly accounts", "pr5", 3, day(40)),
  lt("l12", "Look into a standing desk", "pr1", 1, null),
  lt("l13", "Read the Stripe tax docs", "pr1", 2, null),
  lt("l14", "Write a backup restore guide", "pr2", 3, null),
  lt("l15", "Clean up old VPS plans", "pr2", 1, null),
  lt("l16", "Record three short videos", "pr3", 3, null),
  lt("l17", "Update the case studies page", "pr3", 1, null),
  lt("l18", "Fix the bike light", "pr4", 1, null),
];
function mockDue(text: string): { date: string; string: string } | null {
  const scheduled = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/.exec(text);
  if (scheduled) return { date: scheduled[1] + (scheduled[2] ? "T" + scheduled[2] + ":00" : ""), string: text };
  const t = text.toLowerCase();
  const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  let offset: number | null = null;
  if (/\btoday\b/.test(t)) offset = 0;
  else if (/\btomorrow\b/.test(t)) offset = 1;
  else {
    const i = names.findIndex((n) => new RegExp(`\\b${n}`).test(t));
    if (i >= 0) offset = ((i - new Date().getDay() + 6) % 7) + 1;
  }
  if (offset === null) return null;
  const m = /(\d{1,2})\s*(am|pm)/.exec(t);
  let time = "";
  if (m) {
    const h = (Number(m[1]) % 12) + (m[2] === "pm" ? 12 : 0);
    time = `T${String(h).padStart(2, "0")}:00:00`;
  }
  return { date: day(offset) + time, string: text };
}

const closed = new Map<string, { today?: TodayTask; list?: ListTask }>();
let subSeq = 0;
const comments = new Map<string, TaskComment[]>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockBridge: TodayBridge = {
  status: async () => ({ ...status }),
  tasks: async () => {
    maybeFail();
    return tasks.map((t) => ({ ...t }));
  },
  closeTask: async (id) => {
    await wait(300);
    closed.set(id, { today: tasks.find(t => t.id === id), list: listed.find(t => t.id === id) });
    tasks = tasks.filter((t) => t.id !== id);
    listed = listed.filter((t) => t.id !== id);
  },
  addSubtasks: async (_p, items) => items.length,
  comments: async id => [...(comments.get(id) ?? [])],
  addComment: async (id, content, requestId) => {
    await wait(100);
    const items = comments.get(id) ?? [];
    const prior = items.find(c => c.id === requestId);
    if (prior) return prior;
    const comment = { id: requestId, content, postedAt: new Date().toISOString() };
    comments.set(id, [...items, comment]);
    return comment;
  },
  createSubtasks: async (parentId, items) => {
    await wait(200);
    const parent = listed.find(t => t.id === parentId);
    return items.map(item => {
      const id = "mock-sub-" + ++subSeq;
      if (parent) listed.push({ ...lt(id, item.content, parent.projectId, 1, null), parentId });
      return id;
    });
  },
  reopenTask: async (id) => {
    await wait(100);
    const old = closed.get(id);
    if (old?.today) tasks.push(old.today);
    if (old?.list) listed.push(old.list);
    closed.delete(id);
  },
  claude: async (_model, system, user) => {
    await wait(300);
    if (system.startsWith("You write small steps")) {
      const ids = user.split("\n").slice(1).map((l) => l.split(" | ")[0]);
      return {
        stopReason: "end_turn",
        text: JSON.stringify({
          tasks: ids.map((id) => ({
            id,
            steps: ["Open the file or page it lives in", "Do the first small piece", "Check it and note what is left"],
          })),
        }),
      };
    }
    if (system.startsWith("You sort a person's to-do items")) {
      const rows = user.split("\n").filter((l) => l.includes(" | "));
      const pick = (title: string, project: string) =>
        /luxvps|momentum/i.test(project) || /pricing|onboarding|slides|firewall/i.test(title)
          ? "Business"
          : /invoice|accountant|pay|tax/i.test(title)
            ? "Admin"
            : "Personal";
      return {
        stopReason: "end_turn",
        text: JSON.stringify({
          tasks: rows.map((l) => {
            const [id, title, project] = l.split(" | ");
            return { id, topic: pick(title, project) };
          }),
        }),
      };
    }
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
    const asked = /Question: (.*)/.exec(user)?.[1] ?? "";
    const reply = (o: object) => ({
      stopReason: "end_turn",
      text: JSON.stringify({ title: "", body: "", taskId: "", minutes: 0, steps: [], ...o }),
    });
    if (/notes|sneaky/i.test(asked)) {
      const lines = ["Balance funds", "Draft the newsletter", "Pay the invoice"];
      return reply({ kind: "notes", steps: lines.map((text) => ({ text, minutes: 0 })) });
    }
    if (/match/i.test(asked)) {
      // First only a heading, like Haiku once did; the second try has the answer.
      if (!user.includes("no answer in it")) return reply({ kind: "text", title: "Does this match your calendar?" });
      const memory = user.includes("The chat so far");
      return reply({ kind: "text", title: "Yes, it fits", body: memory ? "The plan above ends before your next event." : "(no chat history came along)" });
    }
    if (/plan/i.test(asked)) {
      const steps = ["20:00 Balance funds", "20:30 Draft the newsletter", "21:30 Pay the invoice"];
      return reply({ kind: "plan", title: "Today's plan", steps: steps.map((text) => ({ text, minutes: 30 })) });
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
  events: async (timeMin, timeMax, source) => {
    maybeFail();
    if (source === "icloud") {
      await wait(Number(params.get("slow")) || 0);
      if (icloudParam === "offline") throw "offline";
    }
    const visible = events().filter(e => e.allDay || !timeMin || !timeMax ||
      (Date.parse(e.start) < Date.parse(timeMax) && Date.parse(e.end) > Date.parse(timeMin)));
    const shown = visible.filter((e) => sourceOf(e) === source && !hiddenICloud.has(e.calendarId ?? ""));
    return {
      events: shown.map(e => ({ ...e, canUpdate: canEditEvent(e, canEditSource(status, sourceOf(e))) })),
      unread: [],
    };
  },
  listTasks: async () => {
    maybeFail();
    await wait(150);
    return { tasks: listed.map((t) => ({ ...t, due: t.due && { ...t.due } })), projects: projects.map((p) => ({ ...p })) };
  },
  quickAddTask: async (text) => {
    await wait(300);
    const pr = /#(\S+)/.exec(text);
    const pm = /\bp([1-4])\b/i.exec(text);
    const title = text.replace(/#\S+|\bp[1-4]\b/gi, "").replace(/\b(today|tomorrow|(mon|tue|wed|thu|fri|sat|sun)\w*)\b(\s+\d{1,2}\s*(am|pm))?/gi, "").replace(/\s+/g, " ").trim();
    const due = mockDue(text);
    const id = `l${nextTaskId++}`;
    listed.push({
      id,
      content: title || text,
      projectId: projects.find((p) => pr && p.name.toLowerCase().replace(/\s/g, "") === pr[1].toLowerCase())?.id ?? "pr1",
      priority: pm ? 5 - Number(pm[1]) : 1,
      due: due && { date: due.date, string: due.string, recurring: false },
      parentId: null,
    });
    return { id, hasDue: !!due };
  },
  updateTask: async (id, patch: TaskPatch) => {
    await wait(300);
    if (patch.content?.includes("fail")) throw "offline";
    const t = listed.find((x) => x.id === id);
    if (!t) throw "http_404";
    if (patch.content !== undefined) t.content = patch.content;
    if (patch.description !== undefined) t.description = patch.description;
    if (patch.priority !== undefined) t.priority = patch.priority;
    if (patch.projectId !== undefined) t.projectId = patch.projectId;
    if (patch.dueString !== undefined) {
      const d = patch.dueString.trim() ? mockDue(patch.dueString) : null;
      t.due = d && { date: d.date, string: d.string, recurring: false };
    }
    return { ...t, due: t.due && { ...t.due } };
  },
  deleteTask: async (id) => {
    await wait(300);
    listed = listed.filter((t) => t.id !== id);
  },
  todoistSetToken: async () => "ok",
  todoistClearToken: async () => {},
  claudeSetKey: async () => "ok",
  claudeClearKey: async () => {},
  googleConnect: async () => {
    if (status.google === "unavailable") return "no_client";
    await wait(600);
    if (params.get("connect") === "partial") return "partial";
    status.google = "connected";
    status.googleEmail = MOCK_EMAIL;
    status.canEdit = true;
    return "ok";
  },
  googleDisconnect: async () => {
    status.google = "disconnected";
    status.googleEmail = null;
    status.canEdit = false;
  },
  icloudConnect: async (email, password) => {
    await wait(700);
    const again = !email && !password && status.icloud === "reconnect";
    if (again) email = MOCK_EMAIL;
    if (!email.includes("@")) return "bad_email";
    if (!again && !/^([a-z]{4}[- ]?){4}$/i.test(password.trim())) return "not_app_password";
    if (/^wron/i.test(password)) return "auth";
    status.icloud = "connected";
    status.icloudEmail = email.trim();
    return "ok";
  },
  icloudDisconnect: async () => {
    status.icloud = "disconnected";
    status.icloudEmail = null;
  },
  icloudCalendars: async () => {
    await wait(300);
    return [MOCK_CALENDARS[4], MOCK_CALENDARS[5]].map((c) => ({ id: c.id, name: c.name, shown: !hiddenICloud.has(c.id) }));
  },
  icloudShowCalendar: async (id, shown) => {
    await wait(200);
    if (shown) hiddenICloud.delete(id);
    else hiddenICloud.add(id);
  },
  calendarCreate: async (calendarId, title, start, end) => {
    await wait(500);
    const only = status.google !== "connected" && status.icloud === "connected";
    const cal = Object.values(MOCK_CALENDARS).find((c) => c.id === calendarId && !(only && calendarId === "primary")) ?? MOCK_CALENDARS[only ? 4 : 0];
    needEdit(cal.id);
    if (title.toLowerCase().includes("fail")) throw "forbidden";
    const id = `${sourceOf({ calendarId: cal.id }) === "icloud" ? cal.id : ""}new${created.length + 1}`;
    const calendar = Number(Object.keys(MOCK_CALENDARS).find((k) => MOCK_CALENDARS[Number(k)] === cal));
    created = [...created, { id, etag: '"initial"', title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: false, calendar, calendarId: cal.id, calendarName: cal.name, canEdit: true, canMove: true }];
    return id;
  },
  calendarMove: async (calendarId, eventId, start, end) => {
    await wait(400);
    needEdit(calendarId);
    // ?failMove=1: Google refuses, so the block goes back.
    if (params.get("failMove")) throw "forbidden";
    const times = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
    const event = events().find(e => e.id === eventId && e.calendarId === calendarId);
    if (!event || !canEditEvent(event, true)) throw "read_only";
    rememberEdit({ ...event, ...times });
  },
  calendarUpdate: async (calendarId, eventId, etag, changes, notifyGuests) => {
    await wait(350);
    needEdit(calendarId);
    const event = events().find(e => e.id === eventId && e.calendarId === calendarId);
    if (!event || event.etag !== etag) throw "event_changed";
    if (!canEditEvent(event, true)) throw "read_only";
    if (event.guests && !notifyGuests) throw "guests_changed";
    if (updateFails > 0) {
      updateFails--;
      throw "offline";
    }
    if (params.get("failMove") && changes.start) throw "forbidden";
    return rememberEdit(editedEvent(event, changes));
  },
  calendarDelete: async (calendarId, eventId, etag) => {
    await wait(400);
    // Taking back a new event only knows "the main calendar".
    if (calendarId === "primary" && sourceOf({ id: eventId }) === "icloud") calendarId = MOCK_CALENDARS[4].id;
    needEdit(calendarId);
    if (etag !== undefined && !events().some(e => e.calendarId === calendarId && e.id === eventId && e.etag === etag)) {
      throw "event_changed";
    }
    deleted.add(`${calendarId}\u0000${eventId}`);
  },
  calendarWritable: async (): Promise<WritableCalendar[]> =>
    Object.values(MOCK_CALENDARS)
      .filter((c) => c.canEdit && canEditSource(status, sourceOf({ calendarId: c.id })) && !hiddenICloud.has(c.id))
      .map((c, i) => ({ id: c.id, name: c.name, primary: c.id === "primary" || (i === 0 && status.google !== "connected"), source: sourceOf({ calendarId: c.id }) })),
  calendarOpen: async () => {},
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
    case "drift":
    case "drift2":
      return {
        ...base,
        kind: "drift",
        task: 'Finish "Luxvps Order Journey"',
        label: "Claude",
        appName: "Claude",
        driftCount: which === "drift2" ? 2 : 1,
        reasonRequired: which === "drift2",
        view: null,
        firstStep: null,
      };
    default:
      return null;
  }
}
