import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, getBridge, newRequestId, type TodayBridge } from "../lib/todayBridge";
import {
  apiPriority,
  dueFieldText,
  groupTasks,
  normalizeQuick,
  QUICK_DATES,
  quickPatch,
  readQuick,
  rowMeta,
  uiPriority,
  type GroupKey,
  type QuickPicks,
  type ListTask,
  type ProjectRef,
  type TaskPatch,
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
}

type RowState = { kind: "pending" } | { kind: "error"; message: string; retry: () => void };

// The Tasks tab of the left column: what is overdue and due in the next 7 days, straight
// from Todoist. Every change goes out at once; a row shows it is waiting, and on failure
// it stays as it was with a Retry.
export default function TasksTab({ onChanged, now, topics = false }: Props) {
  const [data, setData] = useState<{ tasks: ListTask[]; projects: ProjectRef[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // The add row's pills. Typed words ("monday", "p1") win over them; see quickPatch.
  const [picks, setPicks] = useState<QuickPicks>({ due: null, prio: null, projectId: null });
  const alive = useRef(true);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const b = await getBridge();
      const l = await b.listTasks();
      if (alive.current) setData(l);
    } catch (e) {
      if (alive.current) setLoadError(errorText(e, "Todoist"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Topic labels: only tasks Haiku hasn't sorted yet (or that changed) are sent, one call at a
  // time; a failed call isn't repeated for the same tasks until the next launch.
  const [topicCache, setTopicCache] = useState<TopicCache>(loadTopicCache);
  const topicBusy = useRef(false);
  const topicFailed = useRef(new Set<string>());
  useEffect(() => {
    if (!topics || !data || topicBusy.current) return;
    const need = tasksNeedingTopics(data.tasks, data.projects, topicCache).filter((t) => !topicFailed.current.has(t.id));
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
  }, [topics, data, topicCache]);

  const setRow = (id: string, s: RowState | null) =>
    setRows((r) => {
      const next = { ...r };
      if (s) next[id] = s;
      else delete next[id];
      return next;
    });

  /** Run one change on a row: pending, then done (row cleared, Today reloads) or error with Retry. */
  const run = useCallback(
    (id: string, job: (b: TodayBridge) => Promise<void>) => {
      const attempt = async () => {
        setRow(id, { kind: "pending" });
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

  const complete = (t: ListTask) => {
    const rid = newRequestId();
    run(t.id, async (b) => {
      await b.closeTask(t.id, rid);
      setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== t.id) });
    });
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
  const add = async () => {
    const text = addText.trim();
    if (!text || adding) return;
    setAdding(true);
    setAddError(null);
    // A retry of the same text reuses the id, so Todoist can't add it twice.
    requestId.current ??= newRequestId();
    try {
      const b = await getBridge();
      const added = await b.quickAddTask(normalizeQuick(text), requestId.current);
      requestId.current = null;
      // Then what the pills say (and today when there is no date at all), on the new task.
      const patch = quickPatch(text, added, picks);
      if (added.id && Object.keys(patch).length > 0) {
        try {
          await b.updateTask(added.id, patch, newRequestId());
        } catch (e) {
          console.error("Focusbox: added the task but could not set its date, priority or project.", e);
        }
      }
      onChangedRef.current();
      if (!alive.current) return;
      setAddText("");
      setPicks({ due: null, prio: null, projectId: null });
      await load();
    } catch (e) {
      if (alive.current) setAddError(errorText(e, "Todoist"));
    } finally {
      if (alive.current) setAdding(false);
    }
  };

  const groups = useMemo(() => (data ? groupTasks(data.tasks, new Date(now)) : []), [data, now]);
  const renderItem = (t: ListTask, groupKey: GroupKey) =>
    data && (
      <li key={t.id} className="tasks-list__item">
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
            state={rows[t.id]}
            onComplete={() => complete(t)}
            onOpen={() => setEditing(t.id)}
          />
        )}
      </li>
    );

  return (
    <div className="tasks-tab">
      <form
        className={`tasks-add${addText.trim() || picks.due !== null || picks.prio !== null || picks.projectId ? " tasks-add--active" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        {/* Drawn, not the "+" character: the font's glyph sat low and right in the ring. */}
        <span className="tasks-add__plus" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 10 10">
            <path d="M5 1.5v7M1.5 5h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          </svg>
        </span>
        <input
          className="tasks-add__input"
          type="text"
          value={addText}
          maxLength={500}
          placeholder="Add a task"
          title="Type a day (monday, tmr) or p1 to p4 right in the name, or use the pills"
          aria-label="Add a task"
          disabled={adding}
          onChange={(e) => {
            setAddText(e.target.value);
            if (requestId.current) requestId.current = null;
          }}
        />
        {(adding || addText.trim()) && (
          <button type="submit" className="tasks-add__btn" disabled={adding}>
            {adding ? "Adding" : "Add"}
          </button>
        )}
        <AddPills text={addText} picks={picks} onPicks={setPicks} projects={data?.projects ?? []} />
      </form>
      {addError && (
        <p className="tasks-tab__error" role="alert">
          {addError}. <button type="button" className="tasks-link" onClick={() => void add()}>Retry</button>
        </p>
      )}
      {loadError && !data && (
        <p className="tasks-tab__error" role="alert">
          {loadError}. <button type="button" className="tasks-link" onClick={() => void load()}>Retry</button>
        </p>
      )}
      {!data && !loadError && <p className="setting__hint tasks-tab__note">Loading tasks</p>}
      {data && groups.length === 0 && <p className="setting__hint tasks-tab__note">Nothing overdue or due in the next 7 days.</p>}
      {data &&
        groups.map((g) => (
          <section key={g.key} className="tasks-group" aria-label={g.label}>
            <h3 className={`tasks-group__title${g.key === "overdue" ? " tasks-group__title--overdue" : ""}`}>
              {g.label}
              <span className="tasks-group__count">{g.tasks.length}</span>
            </h3>
            {topics
              ? groupByTopic(g.tasks, (id) => topicCache[id]?.topic ?? null).map((tg) => (
                  <div key={tg.topic ?? "-"} className="tasks-topic">
                    {tg.topic && <h4 className="tasks-topic__label">{tg.topic}</h4>}
                    <ul className="tasks-list">{tg.tasks.map((t) => renderItem(t, g.key))}</ul>
                  </div>
                ))
              : <ul className="tasks-list">{g.tasks.map((t) => renderItem(t, g.key))}</ul>}
          </section>
        ))}
    </div>
  );
}

function TaskRow({
  task,
  group,
  projects,
  state,
  onComplete,
  onOpen,
}: {
  task: ListTask;
  group: GroupKey;
  projects: ProjectRef[];
  state: RowState | undefined;
  onComplete: () => void;
  onOpen: () => void;
}) {
  const pending = state?.kind === "pending";
  const p = uiPriority(task.priority);
  // The priority shows as the colour of the check circle, the way Todoist does it, so it
  // is left out of the small text under the title.
  const meta = rowMeta(task, group, projects).filter((m) => m !== `P${p}`);
  return (
    // A click anywhere on the row opens the task, not just on its title; the check circle and
    // the Retry link keep their own clicks. (The title stays a button for the keyboard.)
    <div
      className={`tasks-row${pending ? " tasks-row--pending" : ""}${state?.kind === "error" ? " tasks-row--error" : ""}`}
      onClick={(e) => {
        if (pending || (e.target as HTMLElement).closest("input, .tasks-link")) return;
        onOpen();
      }}
    >
      <input
        type="checkbox"
        className={`tasks-row__check tasks-row__check--p${p}`}
        checked={pending}
        disabled={pending}
        aria-label={p === 4 ? `Complete ${task.content}` : `Complete ${task.content}, priority ${p}`}
        title={p === 4 ? undefined : `Priority ${p}`}
        onChange={onComplete}
      />
      <div className="tasks-row__main">
        <button type="button" className="tasks-row__title" disabled={pending}>
          {task.content}
        </button>
        {meta.length > 0 && (
          <div className="tasks-row__meta">
            {meta.map((m, i) => (
              <span key={i}>{m}</span>
            ))}
          </div>
        )}
        {pending && <div className="tasks-row__status" role="status">Saving</div>}
        {state?.kind === "error" && (
          <div className="tasks-row__status tasks-row__status--error" role="alert">
            {state.message}. <button type="button" className="tasks-link" onClick={state.retry}>Retry</button>
          </div>
        )}
      </div>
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
}: {
  text: string;
  picks: QuickPicks;
  onPicks: (p: QuickPicks) => void;
  projects: ProjectRef[];
}) {
  const typed = readQuick(text);
  const pickedDate = QUICK_DATES.find((d) => d.due === picks.due)?.label;
  const dateLabel = typed.day ?? pickedDate ?? "Today";
  const prio = typed.prio ?? picks.prio ?? 4;
  const projectName = projects.find((p) => p.id === picks.projectId)?.name ?? "Inbox";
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
        onClick={() => setOpen((o) => !o)}
      >
        {icon}
        <span className="tasks-chip__text">{label}</span>
        <svg className="tasks-chip__caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="habit__menu tasks-chip-menu__panel" role="menu" aria-label={ariaLabel}>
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
  const [due, setDue] = useState(initialDue);
  const [prio, setPrio] = useState<number>(uiPriority(task.priority));
  const [project, setProject] = useState(task.projectId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => titleRef.current?.focus(), []);
  const projectName = projects.find((p) => p.id === project)?.name ?? "Project";

  const canSave = title.trim().length > 0;
  const submit = () => {
    if (!canSave) return;
    const patch: TaskPatch = {};
    if (title.trim() !== task.content) patch.content = title.trim();
    if (due.trim() !== initialDue.trim()) patch.dueString = due.trim();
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
      <div className="tasks-edit__chips">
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
            size={Math.max(7, due.length + 1)}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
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
