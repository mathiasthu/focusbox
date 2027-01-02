// Today's 3 in Notes (see notesThree.ts for the rules).
//
// Three jobs, all only while the Today view is on:
// 1. `run`: when the day's three are confirmed, write them into the notes (date heading and
//    bullets at the top), with small steps from Claude as a checklist under each bullet,
//    then create those steps as Todoist subtasks whose ids the checklist items remember
//    (after the insert, so no subtask exists without its checklist line).
// 2. `noteChanged`: a tick or untick on such a step completes or reopens its subtask,
//    through a quiet retry queue (stepSyncQueue.ts).
// 3. `jump`: when the timer starts on one of the three, scroll to its line.
//
// Without a Claude key, or when Claude fails, the heading and bullets still go in, with no
// steps and no subtasks. The notes are only ever added to, in one transaction.
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import { getBridge, newRequestId, type TodayBridge, type TodayStatus } from "../lib/todayBridge";
import { MODEL_IDS, type NotesMode } from "../lib/todaySettings";
import type { RankedTask, TodayTask } from "../lib/todayRank";
import type { NotesDoc } from "../lib/store";
import {
  checkedMap,
  dateHeadingText,
  diffChecked,
  missingTasks,
  parseSteps,
  planInsert,
  STEPS_SCHEMA,
  stepsSystemPrompt,
  stepsUserPrompt,
  type ThreeTask,
} from "../lib/notesThree";
import { applyPlan, attachStepIds, jumpToTask, type StepIdEntry } from "../lib/notesThreeEditor";
import { StepSyncQueue } from "../lib/stepSyncQueue";

const K_QUEUE = "focusbox-today-step-sync";
/** How long Claude gets to write the steps before the notes get the bullets alone. */
export const STEPS_TIMEOUT_MS = 20_000;

function loadQueue(): unknown {
  try {
    return JSON.parse(localStorage.getItem(K_QUEUE) ?? "[]");
  } catch {
    return [];
  }
}

function makeQueue(): StepSyncQueue {
  return new StepSyncQueue({
    close: async (id, requestId) => (await getBridge()).closeTask(id, requestId),
    reopen: async (id, requestId) => (await getBridge()).reopenTask(id, requestId),
    newRequestId,
    load: loadQueue,
    save: (entries) => {
      try {
        localStorage.setItem(K_QUEUE, JSON.stringify(entries));
      } catch {
        /* full or private mode: the queue just lives in memory */
      }
    },
    later: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    log: (msg, detail) => console.warn(`Focusbox: ${msg}`, detail ?? ""),
  });
}

interface Args {
  enabled: boolean;
  /** Settings > Today > "Looks right" adds to notes. */
  mode: NotesMode;
  editorRef: RefObject<Editor | null>;
  status: TodayStatus | null;
  /** The current Todoist tasks, to see which already have subtasks. */
  tasks: () => TodayTask[];
  /** The day's three, as shown (for the title of a task to jump to). */
  three: RankedTask[];
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject("timeout"), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Claude's small steps by task id. Each task has its own request, side by side: the steps of a task
 * become subtasks in its project, so nothing of the other two may come near them. A request that
 * fails, is refused or takes too long leaves only its own task without steps.
 */
export async function stepsByTask(
  b: Pick<TodayBridge, "claude">,
  tasks: TodayTask[],
  timeoutMs = STEPS_TIMEOUT_MS,
): Promise<Map<string, string[]>> {
  const found = await Promise.all(
    tasks.map(async (t) => {
      try {
        const reply = await withTimeout(
          b.claude(MODEL_IDS.haiku, stepsSystemPrompt(), stepsUserPrompt(t), STEPS_SCHEMA, 8000),
          timeoutMs,
        );
        if (reply.stopReason === "refusal" || reply.stopReason === "max_tokens") return [];
        return [...parseSteps(reply.text, new Set([t.id]))];
      } catch (e) {
        console.warn("Focusbox: Today's 3 steps unavailable", e);
        return [];
      }
    }),
  );
  return new Map(found.flat());
}

export function useNotesThree({ enabled, mode, editorRef, status, tasks, three }: Args) {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const statusRef = useRef(status);
  statusRef.current = status;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const threeRef = useRef(three);
  threeRef.current = three;
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** Confirmed threes that are still on their way into the notes and Todoist. */
  const running = useRef(0);
  const queue = useRef<StepSyncQueue | null>(null);
  const ticks = useRef<Map<string, boolean>>(new Map());

  const getQueue = () => (queue.current ??= makeQueue());

  const todoistOn = enabled && status?.todoist === true;
  useEffect(() => {
    if (todoistOn) getQueue().resume();
    else queue.current?.stop();
  }, [todoistOn]);

  /** Ask Claude for steps (no subtasks yet). Never throws: no steps is a fine answer. */
  async function stepsFor(items: ThreeTask[], all: Map<string, TodayTask>): Promise<void> {
    if (!statusRef.current?.claude) return;
    const known = tasksRef.current();
    // A task that already has subtasks in Todoist keeps them; we add no second set.
    const want = items.filter((t) => all.has(t.id) && !known.some((k) => k.parentId === t.id));
    if (!want.length) return;
    const byId = await stepsByTask(await getBridge(), want.map((t) => all.get(t.id) as TodayTask));
    // The steps go in the notes first, as plain checkboxes; the Todoist subtasks are created
    // after the insert is final (see `attachSubtasks`), so none is left without a checklist.
    for (const t of want) {
      const texts = byId.get(t.id);
      if (texts) t.steps = texts.map((text) => ({ text, todoistId: null }));
    }
  }

  /** Create the subtasks for steps that are now in the notes and write their ids into those lines. */
  async function attachSubtasks(todo: ThreeTask[], heading: string): Promise<void> {
    const b = await getBridge();
    const entries: StepIdEntry[] = [];
    await Promise.all(
      todo
        .filter((t) => t.steps.length)
        .map(async (t) => {
          let ids: (string | null)[] = [];
          try {
            ids = await b.createSubtasks(
              t.id,
              t.steps.map((s) => ({ content: s.text, minutes: null, requestId: newRequestId() })),
            );
          } catch (e) {
            console.warn("Focusbox: couldn't create subtasks for", t.id, e);
          }
          entries.push({ title: t.title, steps: t.steps.map((s, i) => ({ text: s.text, id: ids[i] ?? null })) });
        }),
    );
    const created = entries.flatMap((e) => e.steps.map((s) => s.id)).filter((id): id is string => !!id);
    if (!created.length) return;
    const ed = editorRef.current;
    let leftover = created;
    if (ed && !ed.isDestroyed) {
      const res = attachStepIds(ed, heading, entries);
      leftover = res.leftover;
      // A step ticked while its subtask was being made: tell Todoist now.
      for (const a of res.attached) if (a.checked && enabledRef.current) getQueue().enqueue(a.id, true);
    }
    // No line to hold them (editor gone, line edited or deleted): complete them rather than
    // leave subtasks in Todoist that no checklist shows.
    for (const id of leftover) {
      try {
        await b.closeTask(id, newRequestId());
      } catch (e) {
        console.warn("Focusbox: couldn't close an unused step subtask", id, e);
      }
    }
  }

  async function doRun(rows: RankedTask[]): Promise<void> {
    if (!enabledRef.current || statusRef.current?.todoist !== true) return;
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const heading = dateHeadingText(new Date());
    const picked: ThreeTask[] = rows.map((r) => ({ id: r.task.id, title: r.title, steps: [] }));
    const todo = missingTasks(editor.getJSON(), heading, picked);
    if (!todo.length) return;
    if (modeRef.current === "steps") await stepsFor(todo, new Map(rows.map((r) => [r.task.id, r.task])));
    // Read the notes again: something (typing, sync from another device) may have changed
    // while Claude answered. Tasks that are now there are left alone.
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed || !enabledRef.current) return;
    // Only the tasks still missing now get inserted, and only those get subtasks.
    const inserting = missingTasks(ed.getJSON(), heading, todo);
    if (!applyPlan(ed, planInsert(ed.getJSON(), heading, todo))) return;
    await attachSubtasks(inserting, heading);
  }

  /** The three were just confirmed: put them in the notes. Safe to call twice. */
  const run = useCallback((rows: RankedTask[]) => {
    if (!enabledRef.current || modeRef.current === "off" || !rows.length) return;
    running.current++;
    chain.current = chain.current
      .then(() => doRun(rows))
      .catch((e) => console.error("Focusbox: Today's 3 in Notes failed", e))
      .finally(() => void running.current--);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The timer started on a task: scroll to its line, after any insert still under way. */
  const jump = useCallback((taskId: string) => {
    if (!enabledRef.current) return;
    const row = threeRef.current.find((r) => r.task.id === taskId);
    if (!row) return;
    chain.current = chain.current
      .then(() => {
        const ed = editorRef.current;
        if (ed && !ed.isDestroyed) jumpToTask(ed, dateHeadingText(new Date()), row.title);
      })
      .catch((e) => console.error("Focusbox: jump to Today's task failed", e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The notes were loaded or changed by sync: this is the new baseline for ticks, nothing is sent. */
  const baseline = useCallback((doc: NotesDoc) => {
    ticks.current = checkedMap(doc);
  }, []);

  /** The user changed the notes: a step ticked or unticked goes to Todoist. */
  const noteChanged = useCallback((doc: NotesDoc) => {
    const next = checkedMap(doc);
    const changes = diffChecked(ticks.current, next);
    ticks.current = next;
    if (!enabledRef.current) return;
    for (const c of changes) getQueue().enqueue(c.id, c.checked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { run, jump, baseline, noteChanged, busy: () => running.current > 0 };
}
