import "./TaskListDesign.css";
import { playLeave, TICK_HOLD_MS } from "../lib/leave";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, getBridge, newRequestId, type TodayBridge } from "../lib/todayBridge";
import {
  apiPriority,
  dueFieldText,
  dueToSend,
  groupNoDate,
  groupProject,
  groupTasks,
  normalizeQuick,
  parseView,
  projectCounts,
  QUICK_DATES,
  quickFallback,
  quickPatch,
  readQuick,
  dueText,
  uiPriority,
  viewKey,
  type GroupKey,
  type QuickFallback,
  type QuickPicks,
  type ListTask,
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

interface Props {
  /** Called after every change that reached Todoist, so the Today view loads again. */
  onChanged: () => void;
  /** Today's date as epoch ms (the app's clock, so a new day regroups the list). */
  now: number;
  /** Small topic labels from Claude Haiku over each day's tasks (Settings > Today, needs the Claude key). */
  topics?: boolean;
  blocked?: string[];
  revision?: number;
  onBusyChange?: (busy: boolean) => void;
}

type RowState = { kind: "pending"; completing: boolean } | { kind: "error"; message: string; retry: () => void };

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
export default function TasksTab({ onChanged, now, onBusyChange, blocked = [], revision, topics = false }: Props) {
  const [data, setData] = useState<{ tasks: ListTask[]; projects: ProjectRef[] } | null>(null);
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
      }
    } catch (e) {
      if (alive.current && generation.current === ticket) setLoadError(errorText(e, "Todoist"));
    }
  }, [blockedKey]);

  // Today can finish a task while this panel stays open. Defer refresh during edits
  // and invalidate any in-flight snapshot before applying local writes.
  const [focus, setFocus] = useState(0);
  const syncKey = JSON.stringify([revision, focus, blocked]);
  const synced = useRef(syncKey);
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
    if (syncKey !== synced.current || !data && !loadError) {
      synced.current = syncKey;
      void load();
    }
  }, [busy, syncKey, load]);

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

  const save = (t: ListTask, patch: TaskPatch) => {
    setEditing(null);
    const rid = newRequestId();
    run(t.id, async (b) => {
      const updated = await b.updateTask(t.id, patch, rid);
      setData((d) => d && { ...d, tasks: d.tasks.map((x) => (x.id === t.id ? updated : x)) });
    });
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
  const renderItem = (t: ListTask, groupKey: GroupKey) =>
    data && (
      <li key={t.id} className={fresh === t.id ? "tasks-list__item tasks-list__item--fresh" : "tasks-list__item"}>
        {editing === t.id ? (
          <TaskEditor
            task={t}
            projects={data.projects}
            onSave={(p) => save(t, p)}
            onDelete={() => remove(t)}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <TaskRow
            task={t}
            group={groupKey}
            projects={data.projects}
            showProject={showProject}
            state={rows[t.id]}
            locked={adding || restoring || composing || blocked.includes(t.id) || held.includes(t.id)}
            onComplete={(row) => complete(t, row)}
            onOpen={() => setEditing(t.id)}
          />
        )}
      </li>
    );

  return (
    <div className="tasks-tab" ref={tab}>
      <ViewTabs view={shownView} onView={setView} tasks={data?.tasks ?? []} projects={data?.projects ?? []} />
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
              {g.label}
              <span className="tasks-group__count">{g.tasks.length}</span>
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
      <div className="tasks-footer">
        {undo && (
          <div className="tasks-undo" role="status">
            <span>{undoError ?? (restoring ? "Reopening task…" : "Task completed")}</span>
            <button type="button" className="undo-toast__btn" onClick={() => void reopen()} disabled={restoring || adding || pendingRow}>
              {undoError ? "Retry" : "Undo"}
            </button>
            {undoError && <button type="button" className="undo-toast__btn" onClick={() => setUndo(null)}>Dismiss</button>}
          </div>
        )}
        {!composing ? (
          <button type="button" className="tasks-compose" ref={addButton} disabled={editing !== null || adding} onClick={() => setComposing(true)}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M9 3v12M3 9h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            Add task
          </button>
        ) : (
          <form
            className="tasks-add tasks-add--active"
            onSubmit={(e) => { e.preventDefault(); void add(); }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || adding) return;
              e.stopPropagation();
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
        )}
      </div>
    </div>
  );
}

function TaskRow({
  task,
  group,
  projects,
  showProject,
  state,
  locked,
  onComplete,
  onOpen,
}: {
  task: ListTask;
  group: GroupKey;
  projects: ProjectRef[];
  showProject: boolean;
  state: RowState | undefined;
  locked: boolean;
  onComplete: (row: HTMLElement | null) => void;
  onOpen: () => void;
}) {
  const pending = state?.kind === "pending";
  const p = uiPriority(task.priority);
  // The priority is in the circle's colour and in words: not everyone can tell red from orange.
  const project = showProject ? projects.find((x) => x.id === task.projectId)?.name : null;
  const date = dueText(task, group);
  const completing = pending && state.completing;
  return (
    // A click anywhere on the row opens the task, not just on its title; the check circle and
    // the Retry link keep their own clicks. (The title stays a button for the keyboard.)
    <div
      className={`tasks-row${pending ? " tasks-row--pending" : ""}${state?.kind === "error" ? " tasks-row--error" : ""}`}
      onClick={(e) => {
        if (pending || locked || (e.target as HTMLElement).closest("input, .tasks-link")) return;
        onOpen();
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
        <button type="button" className="tasks-row__title" disabled={pending || locked}>
          {task.content}
        </button>
        {task.description && <div className="tasks-row__description">{task.description}</div>}
        {(project || date) && (
          <div className="tasks-row__meta">
            {date && <span>{date}</span>}
            {project && <div className="tasks-row__project">{project} <b aria-hidden="true">#</b></div>}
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
        <svg className="tasks-chip__caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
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
  const dateLabel = typed.day ?? QUICK_DATES.find((d) => d.due === (picks.due ?? fallback.due))?.label ?? "Today";
  const prio = typed.prio ?? picks.prio ?? 4;
  const projectName = projects.find((p) => p.id === (picks.projectId ?? fallback.projectId))?.name ?? "Inbox";
  return (
    <div className="tasks-add__pills">
      <ChipMenu
        label={dateLabel}
        ariaLabel="Due date"
        highlight={!!typed.day}
        icon={
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="3" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" fill="none" />
            <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        }
      >
        {(close) =>
          QUICK_DATES.map((d) => (
            <button
              key={d.label}
              type="button"
              role="menuitemradio"
              aria-checked={picks.due === d.due}
              className={`habit__menu-item tasks-chip-menu__item${picks.due === d.due ? " tasks-chip-menu__item--on" : ""}`}
              onClick={() => {
                onPicks({ ...picks, due: d.due });
                close();
              }}
            >
              {d.label}
            </button>
          ))
        }
      </ChipMenu>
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
        <svg className="tasks-chip__caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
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

function TaskEditor({
  task,
  projects,
  onSave,
  onDelete,
  onCancel,
}: {
  task: ListTask;
  projects: ProjectRef[];
  onSave: (p: TaskPatch) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const initialDue = useMemo(() => dueFieldText(task), [task]);
  const [title, setTitle] = useState(task.content);
  const [description, setDescription] = useState(task.description ?? "");
  const [due, setDue] = useState(initialDue);
  const [prio, setPrio] = useState<number>(uiPriority(task.priority));
  const [project, setProject] = useState(task.projectId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Quick dates under the due field while it has the caret.
  const [dueOpen, setDueOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => titleRef.current?.focus(), []);
  const projectName = projects.find((p) => p.id === project)?.name ?? "Project";

  const canSave = title.trim().length > 0;
  const submit = () => {
    if (!canSave) return;
    const patch: TaskPatch = {};
    if (title.trim() !== task.content) patch.content = title.trim();
    if (description !== (task.description ?? "")) patch.description = description.trim();
    if (due.trim() !== initialDue.trim()) patch.dueString = dueToSend(due);
    if (apiPriority(prio) !== task.priority) patch.priority = apiPriority(prio);
    if (project !== task.projectId) patch.projectId = project;
    if (Object.keys(patch).length === 0) onCancel();
    else onSave(patch);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      submit();
    }
  };

  return (
    // Same shape as a task row: the priority ring, then the title, then small pills for the
    // date, priority and project, so editing looks like the row it replaces.
    <div className="tasks-edit" onKeyDown={keys}>
      <div className="tasks-edit__top">
        <span className={`prio-ring prio-ring--p${prio}`} aria-hidden="true" />
        <input
          ref={titleRef}
          className="tasks-edit__title"
          type="text"
          value={title}
          maxLength={500}
          placeholder="Task name"
          aria-label="Task name"
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <textarea className="tasks-description" rows={2} aria-label="Description" placeholder="Description" maxLength={1000}
        value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="tasks-edit__chips">
        <div
          className="tasks-chip-menu tasks-edit__due"
          onKeyDown={(e) => {
            if (e.key === "Escape" && dueOpen) {
              e.preventDefault();
              e.stopPropagation(); // close the dates, not the editor
              setDueOpen(false);
            }
          }}
        >
          <label className="tasks-chip tasks-chip--input" title="Due: tomorrow, fri 3pm, 20 dec; empty for none">
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2" y="3" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" fill="none" />
              <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              value={due}
              maxLength={200}
              placeholder="No date"
              aria-label="Due date"
              style={{ width: `${Math.max(7, due.length) * 0.9 + 0.5}ch` }}
              onFocus={() => setDueOpen(true)}
              onClick={() => setDueOpen(true)}
              onBlur={() => setDueOpen(false)}
              onChange={(e) => setDue(e.target.value)}
            />
          </label>
          {dueOpen && (
            // The press keeps the caret in the field, so picking doesn't count as leaving it.
            <div className="habit__menu tasks-chip-menu__panel" role="group" aria-label="Quick dates" onMouseDown={(e) => e.preventDefault()}>
              {QUICK_DATES.map((d) => (
                <button
                  key={d.label}
                  type="button"
                  tabIndex={-1}
                  className="habit__menu-item tasks-chip-menu__item"
                  onClick={() => {
                    setDue(d.due);
                    setDueOpen(false);
                  }}
                >
                  {d.label}
                </button>
              ))}
              <span className="tasks-edit__due-hint">Or type: fri 3pm, 20 dec</span>
            </div>
          )}
        </div>
        <ChipMenu
          label={prio === 4 ? "P4" : `P${prio}`}
          ariaLabel="Priority"
          icon={<span className={`prio-ring prio-ring--small prio-ring--p${prio}`} aria-hidden="true" />}
        >
          {(close) =>
            [1, 2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                role="menuitemradio"
                aria-checked={prio === n}
                className={`habit__menu-item tasks-chip-menu__item${prio === n ? " tasks-chip-menu__item--on" : ""}`}
                onClick={() => {
                  setPrio(n);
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
                aria-checked={project === pr.id}
                className={`habit__menu-item tasks-chip-menu__item${project === pr.id ? " tasks-chip-menu__item--on" : ""}`}
                onClick={() => {
                  setProject(pr.id);
                  close();
                }}
              >
                {pr.name}
              </button>
            ))
          }
        </ChipMenu>
      </div>
      {confirmDelete ? (
        <div className="tasks-edit__actions" role="alertdialog" aria-label="Delete task">
          <span className="tasks-edit__confirm">Delete this task for good?</span>
          <span className="tasks-edit__spacer" />
          <button type="button" className="upnext__quiet" onClick={() => setConfirmDelete(false)}>
            Keep it
          </button>
          <button type="button" className="tasks-edit__btn tasks-edit__btn--danger" onClick={onDelete}>
            Delete
          </button>
        </div>
      ) : (
        <div className="tasks-edit__actions">
          <button type="button" className="upnext__quiet tasks-edit__delete" onClick={() => setConfirmDelete(true)}>
            Delete
          </button>
          <span className="tasks-edit__spacer" />
          <button type="button" className="upnext__quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="tasks-edit__btn" disabled={!canSave} onClick={submit}>
            Save
          </button>
        </div>
      )}
    </div>
  );
}
