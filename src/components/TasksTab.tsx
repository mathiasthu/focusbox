import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, getBridge, newRequestId, type TodayBridge } from "../lib/todayBridge";
import {
  apiPriority,
  dueFieldText,
  groupTasks,
  rowMeta,
  uiPriority,
  type GroupKey,
  type ListTask,
  type ProjectRef,
  type TaskPatch,
} from "../lib/todoistTasks";

interface Props {
  /** Called after every change that reached Todoist, so the Today view loads again. */
  onChanged: () => void;
  /** Today's date as epoch ms (the app's clock, so a new day regroups the list). */
  now: number;
}

type RowState = { kind: "pending" } | { kind: "error"; message: string; retry: () => void };

// The Tasks tab of the left column: what is overdue and due in the next 7 days, straight
// from Todoist. Every change goes out at once; a row shows it is waiting, and on failure
// it stays as it was with a Retry.
export default function TasksTab({ onChanged, now }: Props) {
  const [data, setData] = useState<{ tasks: ListTask[]; projects: ProjectRef[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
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
      await b.quickAddTask(text, requestId.current);
      requestId.current = null;
      onChangedRef.current();
      if (!alive.current) return;
      setAddText("");
      await load();
    } catch (e) {
      if (alive.current) setAddError(errorText(e, "Todoist"));
    } finally {
      if (alive.current) setAdding(false);
    }
  };

  const groups = useMemo(() => (data ? groupTasks(data.tasks, new Date(now)) : []), [data, now]);

  return (
    <div className="tasks-tab">
      <form
        className="tasks-add"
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
          title="Quick add, for example: Call Sam tomorrow p1 #Luxvps"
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
            <ul className="tasks-list">
              {g.tasks.map((t) => (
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
                      group={g.key}
                      projects={data.projects}
                      state={rows[t.id]}
                      onComplete={() => complete(t)}
                      onOpen={() => setEditing(t.id)}
                    />
                  )}
                </li>
              ))}
            </ul>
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
    <div className={`tasks-row${pending ? " tasks-row--pending" : ""}${state?.kind === "error" ? " tasks-row--error" : ""}`}>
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
        <button type="button" className="tasks-row__title" onClick={onOpen} disabled={pending}>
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
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="tasks-edit" onKeyDown={keys}>
      <label className="tasks-edit__field">
        <span>Title</span>
        <input ref={titleRef} type="text" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="tasks-edit__field">
        <span>Due</span>
        <input
          type="text"
          value={due}
          maxLength={200}
          placeholder="tomorrow, fri 3pm, or empty for none"
          onChange={(e) => setDue(e.target.value)}
        />
      </label>
      <div className="tasks-edit__row">
        <div className="tasks-edit__field" role="group" aria-label="Priority">
          <span>Priority</span>
          <div className="tasks-edit__prio">
            {[1, 2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                className={`tasks-edit__prio-opt tasks-edit__prio-opt--p${n}${prio === n ? " tasks-edit__prio-opt--on" : ""}`}
                aria-pressed={prio === n}
                onClick={() => setPrio(n)}
              >
                P{n}
              </button>
            ))}
          </div>
        </div>
        <label className="tasks-edit__field tasks-edit__field--grow">
          <span>Project</span>
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            {!projects.some((p) => p.id === project) && <option value={project}>Current project</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {confirmDelete ? (
        <div className="tasks-edit__actions" role="alertdialog" aria-label="Delete task">
          <span className="tasks-edit__confirm">Delete this task for good?</span>
          <button type="button" className="btn tasks-edit__danger" onClick={onDelete}>
            Delete
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => setConfirmDelete(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <div className="tasks-edit__actions">
          <button type="button" className="btn tasks-edit__delete" onClick={() => setConfirmDelete(true)}>
            Delete
          </button>
          <span className="tasks-edit__spacer" />
          <button type="button" className="btn btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={!canSave} onClick={submit}>
            Save
          </button>
        </div>
      )}
    </div>
  );
}
