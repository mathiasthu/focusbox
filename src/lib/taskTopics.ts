// Topic labels in the Tasks tab ("Business", "Admin", "Personal"): Claude Haiku sorts each
// task into one short topic, and the tab shows small labels over the tasks of each day.
// Off by default (Settings > Today). Device-local, like the other Today switches.
//
// Each task's topic is kept with the title and project it was given for, so only new or
// changed tasks go to Haiku; the list never waits on it. Without a Claude key or when the call
// fails, the list just shows without labels.

import { cutText } from "./cutText";
import type { ListTask, ProjectRef } from "./todoistTasks";

const K_ON = "focusbox-task-topics";
const K_CACHE = "focusbox-task-topic-cache";
export const MAX_TOPICS = 5;
/** Tasks sent per call; more wait for the next load. */
export const TOPIC_BATCH = 60;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode or full: just not remembered */
  }
}

export function getTaskTopicsOn(): boolean {
  return read(K_ON) === "1";
}
export function storeTaskTopicsOn(on: boolean): void {
  write(K_ON, on ? "1" : null);
}

/** Task id -> the topic, and the title/project it was given for. */
export type TopicCache = Record<string, { sig: string; topic: string }>;

export function loadTopicCache(): TopicCache {
  try {
    const v = JSON.parse(read(K_CACHE) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as TopicCache) : {};
  } catch {
    return {};
  }
}
export function saveTopicCache(c: TopicCache): void {
  write(K_CACHE, JSON.stringify(c));
}

function projectName(t: ListTask, projects: ProjectRef[]): string {
  return projects.find((p) => p.id === t.projectId)?.name ?? "";
}

export function topicSig(t: ListTask, projects: ProjectRef[]): string {
  return `${t.content}\u0001${projectName(t, projects)}`;
}

/** The tasks Haiku hasn't sorted yet, or whose title or project changed since. */
export function tasksNeedingTopics(tasks: ListTask[], projects: ProjectRef[], cache: TopicCache): ListTask[] {
  return tasks.filter((t) => cache[t.id]?.sig !== topicSig(t, projects)).slice(0, TOPIC_BATCH);
}

/** Topics in use, most used first, so Haiku reuses them instead of inventing near-twins. */
export function knownTopics(cache: TopicCache): string[] {
  const n = new Map<string, number>();
  for (const v of Object.values(cache)) n.set(v.topic, (n.get(v.topic) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

export const TOPIC_SYSTEM = [
  "You sort a person's to-do items into a few broad topics, so a list reads at a glance.",
  `Use at most ${MAX_TOPICS} topics in total across all items, each one or two plain words in Title Case,`,
  'for example "Business", "Admin", "Money", "Health", "Home", "Personal", "Travel".',
  "Reuse the existing topics when they fit; add a new one only when nothing fits.",
  "The project name is a strong hint but not the answer: an Inbox item still gets a real topic.",
  "Answer as JSON: tasks, a list of { id, topic } with every id given.",
].join("\n");

export const TOPIC_SCHEMA = {
  type: "object",
  properties: {
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, topic: { type: "string" } },
        required: ["id", "topic"],
        additionalProperties: false,
      },
    },
  },
  required: ["tasks"],
  additionalProperties: false,
} as const;

export function topicUserPrompt(tasks: ListTask[], projects: ProjectRef[], existing: string[]): string {
  const lines = tasks.map((t) => `${t.id} | ${cutText(t.content.replace(/\s+/g, " "), 200)} | ${projectName(t, projects) || "Inbox"}`);
  return [`Existing topics: ${existing.length ? existing.join(", ") : "none yet"}`, "Items (id | title | project):", ...lines].join("\n");
}

/** One or two words, Title Case, at most 20 characters; null when nothing usable. */
export function cleanTopic(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const words = raw
    .replace(/[^\p{L}\p{N}' -]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .slice(0, 2);
  if (words.length === 0) return null;
  const t = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return cutText(t, 20).trim();
}

/** Haiku's reply as id -> topic, only for ids that were asked about. */
export function parseTopics(text: string, asked: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const v = JSON.parse(text) as { tasks?: { id?: unknown; topic?: unknown }[] };
    for (const item of v.tasks ?? []) {
      const id = typeof item.id === "string" ? item.id : null;
      const topic = cleanTopic(item.topic);
      if (id && asked.has(id) && topic) out[id] = topic;
    }
  } catch {
    /* unreadable: nothing this time */
  }
  return out;
}

/** The cache with the new topics, without tasks that are gone. */
export function mergeTopics(
  cache: TopicCache,
  found: Record<string, string>,
  tasks: ListTask[],
  projects: ProjectRef[],
): TopicCache {
  const live = new Map(tasks.map((t) => [t.id, t]));
  const next: TopicCache = {};
  for (const [id, v] of Object.entries(cache)) if (live.has(id)) next[id] = v;
  for (const [id, topic] of Object.entries(found)) {
    const t = live.get(id);
    if (t) next[id] = { sig: topicSig(t, projects), topic };
  }
  return next;
}

export interface TopicGroup<T> {
  /** null: not sorted yet (shown last, without a label). */
  topic: string | null;
  tasks: T[];
}

/** One day's tasks under their topics: topics in order of their first task, unsorted last. */
export function groupByTopic<T extends { id: string }>(tasks: T[], topicOf: (id: string) => string | null): TopicGroup<T>[] {
  const groups = new Map<string | null, T[]>();
  for (const t of tasks) {
    const k = topicOf(t.id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  const out = [...groups.entries()].filter(([k]) => k !== null).map(([topic, ts]) => ({ topic, tasks: ts }));
  const rest = groups.get(null);
  if (rest) out.push({ topic: null, tasks: rest });
  return out;
}
