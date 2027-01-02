import TaskDetail from "./TaskDetail";
import "./TaskListDesign.css";
import "./DayTasks.css";
import { DayText, ProjectDot, dayTaskOrder } from "./DayTaskContent";
import { playLeave, TICK_HOLD_MS } from "../lib/leave";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errorText, getBridge, newRequestId, type TodayBridge } from "../lib/todayBridge";
import {
  groupNoDate,
  groupProject,
  groupTasks,
  normalizeQuick,
  parseView,
  projectCounts,
  QUICK_DATES,
  addedNote,
  quickDateLabel,
  quickDay,
  repeatsInWords,
  quickFallback,
  quickPatch,
  readQuick,
  dayKey,
  dueText,
  dueTone,
  uiPriority,
  viewKey,
  type GroupKey,
  type QuickFallback,
  type QuickPicks,
  type ListTask,
  type TaskList,
  type ProjectRef,
  type TaskPatch,
  type TasksView,
} from "../lib/todoistTasks";
import {
  groupByTopic,
  knownTopics,
  loadTopicCache,
  mergeTopics,
  parseTopics,
  saveTopicCache,
  tasksNeedingTopics,
  TOPIC_SCHEMA,
  TOPIC_SYSTEM,
  topicUserPrompt,
  type TopicCache,
} from "../lib/taskTopics";
import { MODEL_IDS } from "../lib/todaySettings";
import { CalendarIcon, ChevronDownIcon, ListChecksIcon, PlusIcon } from "./icons";
import { Calendar, displayDay, SchedulePicker } from "./SchedulePicker";
import { readSchedule, scheduleChange } from "../lib/taskSchedule";
import { useSlidingMarker } from "../lib/slidingMarker";

interface Props {
  /** Called after every change that reached Todoist, so the Today view loads again. */
  onChanged: () => void;
  /** Today's date as epoch ms (the app's clock, so a new day regroups the list). */
  now: number;
  /** Small topic labels from Claude Haiku over each day's tasks (Settings > Today, needs the Claude key). */
  topics?: boolean;
  wholeDay?: boolean;
  dayHeader?: (add: ReactNode) => ReactNode;
  blocked?: string[];
  revision?: number;
  onBusyChange?: (busy: boolean) => void;
  /** The last list, kept by the panel while this tab is away, so coming back shows it at
   * once and loads again behind it instead of starting from "Loading tasks". */
  kept?: { current: TaskList | null };
}

type RowState = { kind: "pending"; completing: boolean } | { kind: "error"; message: string; retry: () => void };

/** The overdue tasks a new date can be given to: all but the repeating ones. */
const movable = (tasks: ListTask[]) => tasks.filter((t) => !t.due?.recurring);
const countText = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The last view, device-local like the left column's tab (not in the synced settings). */
const VIEW_KEY = "focusbox-tasks-view";
function loadView(): TasksView {
  try {
    return parseView(localStorage.getItem(VIEW_KEY));
  } catch {
    return { kind: "upcoming" };
  }
}

// The Tasks tab of the left column, straight from Todoist, in three views: Upcoming (overdue
// and the next 7 days), No date, and one project (or all of them). Every change goes out at
// once; a row shows it is waiting, and on failure it stays as it was with a Retry.
export default function TasksTab({ onChanged, now, onBusyChange, blocked = [], revision, topics = false, kept, wholeDay, dayHeader }: Props) {
  const [data, setData] = useState<{ tasks: ListTask[]; projects: ProjectRef[] } | null>(() => kept?.current ?? null);
  useEffect(() => {
    if (kept && data) kept.current = data;
  }, [kept, data]);
  // A kept list may be behind Todoist (a task finished from Today's 3, or ticked here just
  // before the tab was left). Its rows show at once but stay locked until the load lands,
  // so a task that is already done cannot be ticked a second time.
  const [stale, setStale] = useState(() => !!kept?.current);
  const [view, setViewState] = useState<TasksView>(loadView);
  const setView = (v: TasksView) => {
    setViewState(v);
    setEditing(null);
    try {
      localStorage.setItem(VIEW_KEY, viewKey(v));
    } catch {
      /* private mode: the view just isn't remembered */
    }
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // The add row's pills. Typed words ("monday", "p1") win over them; see quickPatch.
  const [picks, setPicks] = useState<QuickPicks>({ due: null, prio: null, projectId: null });
  const [composing, setComposing] = useState(false);
  const [description, setDescription] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  /** The task that was just added: it may have a day this list doesn't reach. */
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    if (!added) return;
    const t = window.setTimeout(() => setAdded(null), 10_000);
    return () => window.clearTimeout(t);
  }, [added]);
  const [undo, setUndo] = useState<{ task: ListTask; index: number; rid: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [partial, setPartial] = useState<{ id: string; patch: TaskPatch; rid: string } | null>(null);
  const tab = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const pendingRow = Object.values(rows).some((s) => s.kind === "pending");
  const busy = composing || editing !== null || restoring || adding || pendingRow;
  const canAdd = !!data && !!addText.trim() && !adding && !restoring && editing === null && !pendingRow;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => {
    if (!undo || restoring || undoError) return;
    const timeout = window.setTimeout(() => setUndo(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [undo, restoring, undoError]);
  useEffect(() => {
    if (!fresh) return;
    tab.current?.querySelector(".tasks-list__item--fresh")?.scrollIntoView({ block: "nearest" });
    const timeout = window.setTimeout(() => setFresh(null), 300);
    return () => window.clearTimeout(timeout);
  }, [fresh]);
  useEffect(() => {
    if (composing || editing) return;
    const quick = (e: KeyboardEvent) => {
      if (e.key !== "q" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
      if ((e.target as Element)?.closest?.("input, textarea, select, [contenteditable], [role=dialog]")) return;
      if (!tab.current?.getClientRects().length || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      setComposing(true);
    };
    document.addEventListener("keydown", quick);
    return () => document.removeEventListener("keydown", quick);
  }, [composing, editing]);
  const alive = useRef(true);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A recurring task may be the next occurrence by the time Today finishes.
  // Keep the old row locked through failed refreshes as well as slow ones.
  const [held, setHeld] = useState<string[]>(blocked);
  const blockedKey = JSON.stringify(blocked);
  useEffect(() => {
    if (blocked.length) setHeld(ids => [...new Set([...ids, ...blocked])]);
  }, [blockedKey]);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++generation.current;
    setLoadError(null);
    try {
      const b = await getBridge();
      const l = await b.listTasks();
      if (alive.current && generation.current === ticket) {
        setData(l);
        setHeld(blocked);
        setStale(false);
      }
    } catch (e) {
      if (alive.current && generation.current === ticket) setLoadError(errorText(e, "Todoist"));
    }
  }, [blockedKey]);

  // Today can finish a task while this panel stays open. Defer refresh during edits
  // and invalidate any in-flight snapshot before applying local writes.
  const [focus, setFocus] = useState(0);
  const syncKey = JSON.stringify([revision, focus, blocked]);
  // Starting from a kept list still loads once: it may have changed while the tab was away.
  const synced = useRef<string | null>(data ? null : syncKey);
  useEffect(() => {
    const refresh = () => setFocus(f => f + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  useEffect(() => {
    if (busy && data) {
      generation.current++;
      return;
    }
    // `stale` again here: a load dropped by an edit (above) must run once the edit is over.
    if (syncKey !== synced.current || !data && !loadError || stale) {
      synced.current = syncKey;
      void load();
    }
  }, [busy, syncKey, load, stale]);

  // Topic labels: only tasks Haiku hasn't sorted yet (or that changed) are sent, one call at a
  // time; a failed call isn't repeated for the same tasks until the next launch.
  const [topicCache, setTopicCache] = useState<TopicCache>(loadTopicCache);
  const topicBusy = useRef(false);
  const topicFailed = useRef(new Set<string>());
  // The list now holds every open task, but topics only show in Upcoming, so only its tasks
  // are sent (as before the other views existed).
  const upcoming = useMemo(() => (data ? groupTasks(data.tasks, new Date(now)) : []), [data, now]);
  useEffect(() => {
    if (!topics || !data || topicBusy.current) return;
    const shown = upcoming.flatMap((g) => g.tasks);
    const need = tasksNeedingTopics(shown, data.projects, topicCache).filter((t) => !topicFailed.current.has(t.id));
    if (need.length === 0) return;
    topicBusy.current = true;
    void (async () => {
      try {
        const b = await getBridge();
        const reply = await b.claude(
          MODEL_IDS.haiku,
          TOPIC_SYSTEM,
          topicUserPrompt(need, data.projects, knownTopics(topicCache)),
          TOPIC_SCHEMA,
          2000,
        );
        const found = parseTopics(reply.text, new Set(need.map((t) => t.id)));
        for (const t of need) if (!found[t.id]) topicFailed.current.add(t.id);
        const next = mergeTopics(topicCache, found, data.tasks, data.projects);
        saveTopicCache(next);
        if (alive.current) setTopicCache(next);
      } catch (e) {
        for (const t of need) topicFailed.current.add(t.id);
        console.error("Focusbox: could not sort tasks into topics.", e);
      } finally {
        topicBusy.current = false;
      }
    })();
  }, [topics, data, upcoming, topicCache]);

  const setRow = (id: string, s: RowState | null) =>
    setRows((r) => {
      const next = { ...r };
      if (s) next[id] = s;
      else delete next[id];
      return next;
    });

  /** Run one change on a row: pending, then done (row cleared, Today reloads) or error with Retry. */
  const run = useCallback(
    (id: string, job: (b: TodayBridge) => Promise<void>, completing = false) => {
      const attempt = async () => {
        setRow(id, { kind: "pending", completing });
        try {
          const b = await getBridge();
          await job(b);
          // Todoist changed even if this tab was left meanwhile: Today must reload.
          onChangedRef.current();
          if (!alive.current) return;
          setRow(id, null);
        } catch (e) {
          if (!alive.current) return;
          setRow(id, { kind: "error", message: errorText(e, "Todoist"), retry: () => void attempt() });
        }
      };
      void attempt();
    },
    [],
  );

  // The row's own calendar button: a new day, keeping the time the task had.
  const reschedule = (t: ListTask, day: string) => {
    const original = readSchedule(t.due);
    const change = scheduleChange(original, day, day ? original.time : "");
    const dueString = change.dueString;
    if (!change.valid || dueString === undefined) return;
    const rid = newRequestId();
    run(t.id, async (b) => {
      const updated = await b.updateTask(t.id, { dueString }, rid);
      setData((d) => d && { ...d, tasks: d.tasks.map((x) => (x.id === updated.id ? updated : x)) });
    });
  };

  const complete = (t: ListTask, row: HTMLElement | null) => {
    const rid = newRequestId();
    run(t.id, async (b) => {
      await Promise.all([b.closeTask(t.id, rid), new Promise((resolve) => setTimeout(resolve, TICK_HOLD_MS))]);
      await playLeave(row);
      setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== t.id) });
      if (!t.due?.recurring) {
        setUndoError(null);
        setUndo({ task: t, index: data?.tasks.indexOf(t) ?? 0, rid: newRequestId() });
      } else {
        setUndo(null);
      }
    }, true);
  };

  const reopen = async () => {
    if (!undo || restoring) return;
    setRestoring(true);
    setUndoError(null);
    const { task, index, rid } = undo;
    try {
      const bridge = await getBridge();
      await bridge.reopenTask(task.id, rid);
      setData((d) => {
        if (!d || d.tasks.some((x) => x.id === task.id)) return d;
        const tasks = d.tasks.slice();
        tasks.splice(Math.max(index, 0), 0, task);
        return { ...d, tasks };
      });
      setFresh(task.id);
      setUndo(null);
      onChangedRef.current();
    } catch (e) {
      setUndoError(errorText(e, "Todoist"));
    } finally {
      setRestoring(false);
    }
  };

  const remove = (t: ListTask) => {
    setEditing(null);
    const rid = newRequestId();
    run(t.id, async (b) => {
      await b.deleteTask(t.id, rid);
      setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== t.id) });
    });
  };

  const requestId = useRef<string | null>(null);
  const cancelAdd = () => {
    requestId.current = null;
    setPartial(null);
    setAddError(null);
    setAddText("");
    setDescription("");
    setPicks({ due: null, prio: null, projectId: null });
    setComposing(false);
    requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
  };

  const add = async () => {
    const text = addText.trim();
    if (!canAdd) return;
    setAdding(true);
    setAddError(null);
    setAdded(null);
    try {
      const b = await getBridge();
      let id = partial?.id;
      let details = partial;
      if (!details) {
        requestId.current ??= newRequestId();
        const added = await b.quickAddTask(normalizeQuick(text), requestId.current);
        requestId.current = null;
        id = added.id;
        const patch = quickPatch(text, added, picks, fallback);
        if (description.trim()) patch.description = description.trim();
        if (id && Object.keys(patch).length) details = { id, patch, rid: newRequestId() };
      }
      // If only the second write failed, Retry must never create another task.
      if (details) {
        try {
          await b.updateTask(details.id, details.patch, details.rid);
        } catch (e) {
          setPartial(details);
          setAddError("Task added. Details weren’t saved. " + errorText(e, "Todoist"));
          onChangedRef.current();
          return;
        }
      }
      onChangedRef.current();
      if (!alive.current) return;
      cancelAdd();
      await load();
      setFresh(id ?? null);
      setAdded(id ?? null);
    } catch (e) {
      if (alive.current) setAddError(errorText(e, "Todoist"));
    } finally {
      if (alive.current) setAdding(false);
    }
  };

  // A remembered project that is gone (deleted or archived) falls back to Upcoming.
  const projectGone = !!data && view.kind === "project" && view.projectId !== null && !data.projects.some((p) => p.id === view.projectId);
  const shownView: TasksView = projectGone ? { kind: "upcoming" } : view;
  const fallback = quickFallback(shownView);
  const groups = !data
    ? []
    : shownView.kind === "nodate"
      ? groupNoDate(data.tasks, data.projects)
      : shownView.kind === "project"
        ? groupProject(data.tasks, shownView.projectId, new Date(now))
        : upcoming;
  // The project name is in the group title (No date) or the tab (one project), so rows leave it out.
  const showProject = !(shownView.kind === "nodate" || (shownView.kind === "project" && shownView.projectId !== null));
  const showTopics = topics && shownView.kind === "upcoming";
  const emptyText =
    shownView.kind === "upcoming"
      ? "Nothing overdue or due in the next 7 days."
      : shownView.kind === "nodate"
        ? "Every task has a date."
        : shownView.projectId === null
          ? "No open tasks."
          : `Nothing open in ${data?.projects.find((p) => p.id === shownView.projectId)?.name ?? "this project"}.`;
  const unseen = added && !groups.some((g) => g.tasks.some((t) => t.id === added)) ? data?.tasks.find((t) => t.id === added) : undefined;
  const selected = data?.tasks.find(t => t.id === editing);
  const openedAt = useRef<{ x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{ id: string; top: number; pageTop: number; order: string[] } | null>(null);
  const [direction, setDirection] = useState(0);
  useLayoutEffect(() => {
    const saved = returnTo.current;
    if (!saved) return;
    const page = tab.current?.closest<HTMLElement>(".dt-page");
    if (editing) {
      // On stacked layouts the reader starts at the top of the Tasks section.
      const section = tab.current?.closest<HTMLElement>(".dt-page__tasks");
      if (page && section && page.scrollHeight > page.clientHeight) {
        page.scrollTop += section.getBoundingClientRect().top - page.getBoundingClientRect().top;
      }
      return;
    }
    if (!scroller.current) return;
    returnTo.current = null;
    if (page) page.scrollTop = saved.pageTop;
    scroller.current.scrollTop = saved.top;
    const buttons = Array.from(scroller.current.querySelectorAll<HTMLButtonElement>(".tasks-row__title:enabled"));
    const original = buttons.find(b => b.dataset.dayId === saved.id);
    const target = original ?? buttons[Math.min(saved.order.indexOf(saved.id), buttons.length - 1)];
    (target ?? tab.current?.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus({ preventScroll: true });
    if (!original) target?.scrollIntoView({ block: "nearest" });
  }, [editing]);
  const childCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (wholeDay) for (const t of data?.tasks ?? []) {
      if (t.parentId) counts.set(t.parentId, (counts.get(t.parentId) ?? 0) + 1);
    }
    return counts;
  }, [data, wholeDay]);
  const renderItem = (t: ListTask, groupKey: GroupKey) =>
    data && (
      <li key={t.id} className={fresh === t.id ? "tasks-list__item tasks-list__item--fresh" : "tasks-list__item"}>
        <TaskRow
          task={t}
          wholeDay={wholeDay}
          childrenOpen={childCounts.get(t.id)}
          group={groupKey}
          projects={data.projects}
          showProject={showProject}
          today={dayKey(new Date(now))}
          onReschedule={(day) => reschedule(t, day)}
          state={rows[t.id]}
          locked={stale || adding || restoring || composing || blocked.includes(t.id) || held.includes(t.id)}
          onComplete={(row) => complete(t, row)}
          onOpen={(x, y) => {
            if (wholeDay && scroller.current) {
              const list = scroller.current;
              const order = Array.from(list.querySelectorAll<HTMLButtonElement>(".tasks-row__title:enabled"), b => b.dataset.dayId!);
              const pageTop = list.closest<HTMLElement>(".dt-page")?.scrollTop ?? 0;
              returnTo.current = { id: t.id, top: list.scrollTop, pageTop, order };
              setDirection(0);
            }
            openedAt.current = { x, y };
            setEditing(t.id);
          }}
        />
      </li>
    );

  const unavailable = [...blocked, ...held];
  if (wholeDay && editing) {
    // A child can also be its own list row with an outstanding write.
    for (const [id, state] of Object.entries(rows)) if (state.kind === "pending") unavailable.push(id);
  }
  const order = editing && data && returnTo.current
    ? dayTaskOrder(returnTo.current.order, editing, data.tasks, unavailable)
    : [];
  const detail = selected && data && (
    <TaskDetail
      day={wholeDay ? {
        order, direction,
        go: (id) => {
          setDirection(order.indexOf(id) - order.indexOf(selected.id));
          setEditing(id);
        },
      } : undefined}
      origin={openedAt.current}
      key={selected.id}
      task={selected}
      projects={data.projects}
      subtasks={data.tasks.filter(t => t.parentId === selected.id)}
      blocked={unavailable}
      onClose={() => setEditing(null)}
      onDelete={() => remove(selected)}
      onComplete={() => {
        setEditing(null);
        complete(selected, null);
      }}
      onSaved={updated => {
        setData(d => d && { ...d, tasks: d.tasks.map(t => t.id === updated.id ? updated : t) });
        setEditing(null);
        onChangedRef.current();
        void load();
      }}
      onChildrenChanged={(id, content) => {
        // Show the acknowledged change now. Reconcile with Todoist after editing,
        // when the Today refresh can no longer invalidate the list request.
        if (id) setData(d => {
          if (!d) return d;
          const tasks = d.tasks.filter(t => t.id !== id);
          if (content) tasks.push({ id, content, projectId: selected.projectId,
            priority: 1, due: null, parentId: selected.id });
          return { ...d, tasks };
        });
        setFocus(n => n + 1);
        onChangedRef.current();
      }}
    />
  );
  if (wholeDay && detail) return <div className="tasks-tab" ref={tab}>{detail}</div>;

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const addControl = (
    <button type="button" className="tasks-compose" ref={addButton} disabled={composing || editing !== null || adding} onClick={() => setComposing(true)}>
      <PlusIcon size={wholeDay ? 16 : 18} />
      Add task
    </button>
  );
  const addForm = composing && (
    <form
      data-day-compose={wholeDay || undefined}
      className="tasks-add tasks-add--active"
      onSubmit={(e) => { e.preventDefault(); void add(); }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        if (wholeDay) e.preventDefault();
        e.stopPropagation();
        if (adding) return;
        cancelAdd();
        if (partial) void load();
      }}
    >
      <fieldset disabled={adding || !!partial}>
        <input
          autoFocus
          className="tasks-add__input"
          value={addText}
          maxLength={500}
          placeholder="Task name"
          aria-label="Add a task"
          title="Type a day (monday, tmr) or p1 to p4 right in the name, or use the buttons below"
          onChange={(e) => {
            const day = readQuick(e.target.value).day;
            // A day typed after one was picked is the one that counts.
            if (day && day !== readQuick(addText).day) setPicks((p) => ({ ...p, due: null }));
            setAddText(e.target.value);
            requestId.current = null;
          }}
        />
        <input
          className="tasks-add__input tasks-description"
          value={description}
          maxLength={1000}
          placeholder="Description"
          aria-label="Description"
          onChange={(e) => setDescription(e.target.value)}
        />
        <AddPills text={addText} picks={picks} onPicks={setPicks} projects={data?.projects ?? []} fallback={fallback} />
      </fieldset>
      {addError && <p role="alert" className="tasks-tab__error">{addError}</p>}
      <div className="tasks-add__actions">
        <button type="button" className="tasks-edit__btn" disabled={adding} onClick={() => {
          cancelAdd();
          if (partial) void load();
        }}>{partial ? "Dismiss" : "Cancel"}</button>
        <button type="submit" className="tasks-add__btn" disabled={!canAdd}>
          {adding ? "Saving…" : addError ? "Retry" : "Add task"}
        </button>
      </div>
    </form>
  );
  const list = (
    <>
      {loadError && (
        <p className="tasks-tab__error" role="alert">
          {loadError}. <button type="button" className="tasks-link" onClick={() => void load()}>Retry</button>
        </p>
      )}
      {!data && !loadError && <p className="setting__hint tasks-tab__note">Loading tasks</p>}
      {data && groups.length === 0 && <p className="setting__hint tasks-tab__note">{emptyText}</p>}
      {data &&
        groups.map((g) => (
          <section key={g.key} className="tasks-group" aria-label={g.label}>
            <h3 className={`tasks-group__title${g.key === "overdue" ? " tasks-group__title--overdue" : ""}`}>
              {g.key === "overdue" && movable(g.tasks).length > 0 ? (
                // Overdue is a button: pick a day and every overdue task moves there, each
                // keeping its time. Repeating tasks keep their rule and stay.
                <SchedulePicker id="overdue-move" label="New date for overdue tasks" value={countText(movable(g.tasks).length, "task")}
                  disabled={stale || adding || restoring || composing || g.tasks.some((t) => rows[t.id]?.kind === "pending")}
                  triggerClass="tasks-group__move" title="Pick a new date for the overdue tasks"
                  trigger={<>
                    {g.label}
                    <span className="tasks-group__count">{g.tasks.length}</span>
                    <ChevronDownIcon size={12} />
                  </>}>
                  {(close) => <>
                    <p>
                      Move {countText(movable(g.tasks).length, "overdue task")} to
                      {movable(g.tasks).length < g.tasks.length && ` (${countText(g.tasks.length - movable(g.tasks).length, "repeating task")} stay as they are)`}
                    </p>
                    <Calendar value="" choose={(d) => {
                      close();
                      if (d) movable(g.tasks).forEach((t) => reschedule(t, d));
                    }} />
                  </>}
                </SchedulePicker>
              ) : <>
                {wholeDay && g.key === dayKey(tomorrow) ? "Tomorrow" : g.label}
                <span className="tasks-group__count">{g.tasks.length}</span>
                {wholeDay && g.key === dayKey(tomorrow) && (
                  <time dateTime={g.key}>{tomorrow.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</time>
                )}
              </>}
            </h3>
            {showTopics
              ? groupByTopic(g.tasks, (id) => topicCache[id]?.topic ?? null).map((tg) => (
                  <div key={tg.topic ?? "-"} className="tasks-topic">
                    {tg.topic && <h4 className="tasks-topic__label">{tg.topic}</h4>}
                    <ul className="tasks-list">{tg.tasks.map((t) => renderItem(t, g.key))}</ul>
                  </div>
                ))
              : <ul className="tasks-list">{g.tasks.map((t) => renderItem(t, g.key))}</ul>}
          </section>
        ))}
    </>
  );
  return (
    <div className="tasks-tab" ref={tab}>
      {detail}
      {wholeDay && (dayHeader ? dayHeader(addControl) : addControl)}
      {wholeDay && addForm}
      <ViewTabs view={shownView} onView={v => {
        if (scroller.current) scroller.current.scrollTop = 0;
        setView(v);
      }} tasks={data?.tasks ?? []} projects={data?.projects ?? []} />
      {wholeDay ? <div className="day-task-list" ref={scroller}>{list}</div> : list}
      <div className="tasks-footer">
        {unseen && !composing && (
          <div className="tasks-undo" role="status">
            <span>{addedNote(unseen, shownView, data?.projects ?? [], new Date(now))}</span>
          </div>
        )}
        {undo && (
          <div className="tasks-undo" role="status">
            <span>{undoError ?? (restoring ? "Reopening task…" : "Task completed")}</span>
            <button type="button" className="undo-toast__btn" onClick={() => void reopen()} disabled={restoring || adding || pendingRow}>
              {undoError ? "Retry" : "Undo"}
            </button>
            {undoError && <button type="button" className="undo-toast__btn" onClick={() => setUndo(null)}>Dismiss</button>}
          </div>
        )}
        {!wholeDay && (composing ? addForm : addControl)}
      </div>
    </div>
  );
}

function TaskRow({
  task,
  wholeDay,
  childrenOpen,
  group,
  projects,
  showProject,
  today,
  onReschedule,
  state,
  locked,
  onComplete,
  onOpen,
}: {
  task: ListTask;
  wholeDay?: boolean;
  childrenOpen?: number;
  group: GroupKey;
  projects: ProjectRef[];
  showProject: boolean;
  /** Today's day key, for the colour of the date. */
  today: string;
  onReschedule: (day: string) => void;
  state: RowState | undefined;
  locked: boolean;
  onComplete: (row: HTMLElement | null) => void;
  /** Where the row was clicked, so the task view can grow from there. */
  onOpen: (x: number, y: number) => void;
}) {
  const pending = state?.kind === "pending";
  const p = uiPriority(task.priority);
  // The priority is in the circle's colour and in words: not everyone can tell red from orange.
  const project = showProject ? projects.find((x) => x.id === task.projectId)?.name : null;
  const date = dueText(task, group);
  const tone = dueTone(task, today);
  const day = task.due?.recurring ? "" : readSchedule(task.due).day;
  const completing = pending && state.completing;
  return (
    // A click anywhere on the row opens the task, not just on its title; the check circle and
    // the Retry link keep their own clicks. (The title stays a button for the keyboard.)
    <div
      className={`tasks-row${pending ? " tasks-row--pending" : ""}${state?.kind === "error" ? " tasks-row--error" : ""}`}
      onClick={(e) => {
        if (pending || locked || (e.target as HTMLElement).closest("input, .tasks-link, .tasks-row__actions")) return;
        onOpen(e.clientX, e.clientY);
      }}
    >
      <input
        type="checkbox"
        className={`tasks-row__check tasks-row__check--p${p}`}
        checked={completing}
        disabled={pending || locked}
        aria-label={p === 4 ? `Complete ${task.content}` : `Complete ${task.content}, priority ${p}`}
        title={p === 4 ? undefined : `Priority ${p}`}
        onChange={(e) => onComplete(e.currentTarget.closest<HTMLElement>(".tasks-row"))}
      />
      <div className="tasks-row__main">
        <button type="button" className="tasks-row__title" data-day-id={wholeDay ? task.id : undefined} disabled={pending || locked}>
          {wholeDay ? <DayText text={task.content} /> : task.content}
        </button>
        {!wholeDay && task.description && <div className="tasks-row__description">{task.description}</div>}
        {wholeDay ? (project || date || !!childrenOpen) && (
          <div className="tasks-row__meta">
            {project && <div className="tasks-row__project"><ProjectDot id={task.projectId} />{project}</div>}
            {!!childrenOpen && <span className="day-task-count" title={countText(childrenOpen, "open subtask")}>
              <ListChecksIcon size={15} />{childrenOpen}
            </span>}
            {date && <span className={"tasks-row__due tasks-row__due--" + tone}>{date.replace(/^(\d+) (AM|PM)$/, "$1:00 $2")}</span>}
          </div>
        ) : (project || date) && (
          <div className="tasks-row__meta">
            {date && (
              <span className={`tasks-row__due tasks-row__due--${tone ?? "later"}`}>
                <CalendarIcon size={12} strokeWidth={2} />
                {date}
              </span>
            )}
            {project && <div className="tasks-row__project">{project} <b aria-hidden="true">#</b></div>}
          </div>
        )}
        {/* Shown on hover or keyboard focus: a new date without opening the task. A repeating
            task keeps its rule, so it has no quick date. */}
        {!task.due?.recurring && (
          <div className="tasks-row__actions">
            <SchedulePicker id={"due-" + task.id} label="Date" value={day ? displayDay(day) : "No date"} disabled={pending || locked}
              trigger={<CalendarIcon size={14} />} title="Change date">
              {(close) => <Calendar value={day} choose={(d) => { close(); onReschedule(d); }} />}
            </SchedulePicker>
          </div>
        )}
        {pending && !completing && <div className="tasks-row__status" role="status">Saving</div>}
        {state?.kind === "error" && (
          <div className="tasks-row__status tasks-row__status--error" role="alert">
            {state.message}. <button type="button" className="tasks-link" onClick={state.retry}>Retry</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The views under the add line: Upcoming, No date, and a third tab that opens a menu of
 *  projects (and "All projects"). Once a project is picked, that tab shows its name. */
function ViewTabs({
  view,
  onView,
  tasks,
  projects,
}: {
  view: TasksView;
  onView: (v: TasksView) => void;
  tasks: ListTask[];
  projects: ProjectRef[];
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const counts = useMemo(() => projectCounts(tasks), [tasks]);
  const inProject = view.kind === "project";
  const picked = inProject ? view.projectId : undefined;
  const projectLabel =
    picked === undefined ? "Projects" : picked === null ? "All projects" : (projects.find((p) => p.id === picked)?.name ?? "Projects");
  // The line under the active tab slides to it (TaskListDesign.css draws it).
  useSlidingMarker(rootRef, ".tasks-views__opt--active", [view.kind, projectLabel]);
  const pick = (projectId: string | null) => {
    onView({ kind: "project", projectId });
    setOpen(false);
  };
  const tab = (label: string, v: TasksView, on: boolean) => (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      className={`tasks-views__opt${on ? " tasks-views__opt--active" : ""}`}
      onClick={() => {
        setOpen(false);
        onView(v);
      }}
    >
      {label}
    </button>
  );
  return (
    <div
      className="tasks-views"
      role="tablist"
      aria-label="Which tasks"
      ref={rootRef}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      {tab("Upcoming", { kind: "upcoming" }, view.kind === "upcoming")}
      {tab("No date", { kind: "nodate" }, view.kind === "nodate")}
      <button
        type="button"
        role="tab"
        aria-selected={inProject}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`tasks-views__opt tasks-views__opt--menu${inProject ? " tasks-views__opt--active" : ""}`}
        title={picked ? projectLabel : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {picked ? (
          <span className="tasks-chip__hash" aria-hidden="true">
            #
          </span>
        ) : null}
        <span className="tasks-views__label">{projectLabel}</span>
        <ChevronDownIcon className="tasks-chip__caret" size={9} strokeWidth={2} />
      </button>
      {open && (
        <div className="habit__menu tasks-views__menu" role="menu" aria-label="Projects">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={picked === null}
            className={`habit__menu-item tasks-chip-menu__item tasks-views__item${picked === null ? " tasks-chip-menu__item--on" : ""}`}
            onClick={() => pick(null)}
          >
            <span className="tasks-views__name">All projects</span>
            <span className="tasks-views__count">{tasks.length}</span>
          </button>
          <div className="tasks-views__sep" role="separator" />
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitemradio"
              aria-checked={picked === p.id}
              className={`habit__menu-item tasks-chip-menu__item tasks-views__item${picked === p.id ? " tasks-chip-menu__item--on" : ""}`}
              onClick={() => pick(p.id)}
            >
              <span className="tasks-views__name">
                <span className="tasks-chip__hash" aria-hidden="true">
                  #
                </span>
                {p.name}
              </span>
              <span className="tasks-views__count">{counts.get(p.id) ?? 0}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The add row's date, priority and project pills (shown while the row is in use). A day or
 *  "p1" typed in the name shows here as well and wins over a picked value. */
function AddPills({
  text,
  picks,
  onPicks,
  projects,
  fallback,
}: {
  text: string;
  picks: QuickPicks;
  onPicks: (p: QuickPicks) => void;
  projects: ProjectRef[];
  /** What an untouched pill means in this view. */
  fallback: QuickFallback;
}) {
  const typed = readQuick(text);
  const now = new Date();
  const due = picks.due ?? fallback.due;
  const repeats = repeatsInWords(text);
  // A picked day wins over one in the name, except over a repeat rule (quickPatch does the same).
  const picked = picks.due !== null && !repeats;
  const dateLabel = picked ? quickDateLabel(due, now) : (typed.day ?? (repeats ? "Repeats" : quickDateLabel(due, now)));
  const prio = typed.prio ?? picks.prio ?? 4;
  const projectName = projects.find((p) => p.id === (picks.projectId ?? fallback.projectId))?.name ?? "Inbox";
  return (
    <div className="tasks-add__pills">
      <SchedulePicker
        id="add-due"
        label="Due date"
        value={dateLabel}
        drop
        triggerClass={`tasks-chip${!picked && (typed.day || repeats) ? " tasks-chip--typed" : ""}`}
        trigger={
          <>
            <CalendarIcon size={12} strokeWidth={2} />
            <span className="tasks-chip__text">{dateLabel}</span>
            <ChevronDownIcon className="tasks-chip__caret" size={9} strokeWidth={2} />
          </>
        }
      >
        {(close) => {
          const pick = (due: string) => {
            onPicks({ ...picks, due });
            close();
          };
          return (
            <Calendar
              value={quickDay(due, now)}
              choose={pick}
              shortcuts={QUICK_DATES.map((d) => ({ label: d.label, on: due === d.due, pick: () => pick(d.due) }))}
            />
          );
        }}
      </SchedulePicker>
      <ChipMenu
        label={`P${prio}`}
        ariaLabel="Priority"
        highlight={typed.prio !== null}
        icon={<span className={`prio-ring prio-ring--small prio-ring--p${prio}`} aria-hidden="true" />}
      >
        {(close) =>
          [1, 2, 3, 4].map((n) => (
            <button
              key={n}
              type="button"
              role="menuitemradio"
              aria-checked={picks.prio === n}
              className={`habit__menu-item tasks-chip-menu__item${picks.prio === n ? " tasks-chip-menu__item--on" : ""}`}
              onClick={() => {
                onPicks({ ...picks, prio: n as QuickPicks["prio"] });
                close();
              }}
            >
              <span className={`prio-ring prio-ring--small prio-ring--p${n}`} aria-hidden="true" />
              {PRIO_NAMES[n]}
            </button>
          ))
        }
      </ChipMenu>
      <ChipMenu
        label={projectName}
        ariaLabel="Project"
        icon={
          <span className="tasks-chip__hash" aria-hidden="true">
            #
          </span>
        }
      >
        {(close) =>
          projects.map((pr) => (
            <button
              key={pr.id}
              type="button"
              role="menuitemradio"
              aria-checked={picks.projectId === pr.id}
              className={`habit__menu-item tasks-chip-menu__item${picks.projectId === pr.id ? " tasks-chip-menu__item--on" : ""}`}
              onClick={() => {
                onPicks({ ...picks, projectId: pr.id });
                close();
              }}
            >
              {pr.name}
            </button>
          ))
        }
      </ChipMenu>
    </div>
  );
}

/** A pill that opens a small menu below it (the habit "…" menu's look), closing on a pick, a
 *  click elsewhere or Escape. */
function ChipMenu({
  label,
  icon,
  ariaLabel,
  highlight = false,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  ariaLabel: string;
  /** Set from what was typed (shown in the accent). */
  highlight?: boolean;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  return (
    <div
      className="tasks-chip-menu"
      ref={rootRef}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          e.stopPropagation(); // close the menu, not the editor
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className={`tasks-chip${open ? " tasks-chip--open" : ""}${highlight ? " tasks-chip--typed" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setAbove(rect.bottom + 240 > window.innerHeight && rect.top > window.innerHeight - rect.bottom);
          setOpen((o) => !o);
        }}
      >
        {icon}
        <span className="tasks-chip__text">{label}</span>
        <ChevronDownIcon className="tasks-chip__caret" size={9} strokeWidth={2} />
      </button>
      {open && (
        <div className={`habit__menu tasks-chip-menu__panel${above ? " tasks-chip-menu__panel--above" : ""}`} role="menu" aria-label={ariaLabel}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const PRIO_NAMES: Record<number, string> = { 1: "Priority 1", 2: "Priority 2", 3: "Priority 3", 4: "No priority" };
