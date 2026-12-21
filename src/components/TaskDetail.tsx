import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { errorText, getBridge, newRequestId, type TaskComment, type TodayBridge } from "../lib/todayBridge";
import { apiPriority, uiPriority, type ListTask, type ProjectRef, type TaskPatch } from "../lib/todoistTasks";
import Dropdown from "./Dropdown";
import TaskSchedule from "./TaskSchedule";
import "./TaskDetail.css";
import { MessageSquareIcon, PlusIcon, SendHorizontalIcon, TrashIcon, XIcon } from "./icons";

interface Props {
  task: ListTask;
  projects: ProjectRef[];
  subtasks: ListTask[];
  blocked: string[];
  /** Where the task was clicked (viewport px): the view grows from that point. A keyboard
   *  open reports 0,0 and grows from the middle instead. */
  origin?: { x: number; y: number } | null;
  onClose(): void;
  onDelete(): void;
  onComplete(): void;
  onSaved(task: ListTask): void;
  onChildrenChanged(id: string | null, content?: string): void;
}

/** Keeps a text box as tall as its text, also when its width changes: the view settles
 * after it opens (a scrollbar comes or goes), and a height measured before that is wrong. */
function useFitHeight(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const node = ref.current!;
    let width = -1;
    const fit = () => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      node.style.height = "auto";
      node.style.height = node.scrollHeight + "px";
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(node);
    return () => watch.disconnect();
  }, [ref, value]);
}

const priorities = [1, 2, 3, 4].map(n => ({
  value: String(n),
  label: "Priority " + n,
  icon: <span className={"prio-ring prio-ring--small prio-ring--p" + n} aria-hidden="true" />,
}));

export default function TaskDetail({ task: original, projects, subtasks, blocked, origin, onClose, onDelete, onComplete, onSaved, onChildrenChanged }: Props) {
  // Compare edits only with what was on screen when this task opened.
  const [task] = useState(() => ({ ...original }));
  const dialog = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState(task.content);
  const [description, setDescription] = useState(task.description ?? "");
  const [project, setProject] = useState(task.projectId);
  const [priority, setPriority] = useState(String(uiPriority(task.priority)));
  const [due, setDue] = useState<string>();
  const [valid, setValid] = useState(true);
  const schedule = useCallback((value: string | undefined, ok: boolean) => {
    setDue(value);
    setValid(ok);
  }, []);
  const [confirm, setConfirm] = useState<"delete" | "discard" | null>(null);
  const [subtask, setSubtask] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // The comment box stays out of the way until asked for, unless the task has comments.
  const [talk, setTalk] = useState(false);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const requests = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    if (origin && (origin.x || origin.y)) {
      const box = node.getBoundingClientRect();
      node.style.transformOrigin = `${origin.x - box.left}px ${origin.y - box.top}px`;
    }
    node.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  useFitHeight(titleRef, title);
  useFitHeight(descriptionRef, description);
  useEffect(() => {
    let current = true;
    setReadError("");
    setReading(true);
    void getBridge().then(b => b.comments(task.id)).then(items => {
      if (current) setComments(items.slice().sort((a, b) => a.postedAt.localeCompare(b.postedAt)));
    }).catch(e => {
      if (current) setReadError(errorText(e, "Todoist"));
    }).finally(() => { if (current) setReading(false); });
    return () => { current = false; };
  }, [task.id, refresh]);

  const patch: TaskPatch = {};
  if (title.trim() !== task.content) patch.content = title.trim();
  if (description !== (task.description ?? "")) patch.description = description.trim();
  if (project !== task.projectId) patch.projectId = project;
  if (apiPriority(+priority) !== task.priority) patch.priority = apiPriority(+priority);
  if (due !== undefined) patch.dueString = due;
  const dirty = Object.keys(patch).length > 0 || !valid;
  const unsent = Boolean(draft.trim() || subtask?.trim());
  const moving = project !== task.projectId;
  const locked = !!pending || blocked.includes(task.id);
  const close = () => {
    if (pending) return;
    if (confirm) setConfirm(null);
    else if (dirty || unsent) setConfirm("discard");
    else onClose();
  };

  // Keep the same Todoist request ID on retry, including after an ambiguous timeout.
  async function write(kind: string, payload: string, job: (b: TodayBridge, rid: string) => Promise<void>) {
    if (locked) return;
    const key = kind + ":" + payload;
    const rid = requests.current.get(key) ?? newRequestId();
    requests.current.set(key, rid);
    setPending(kind);
    setError("");
    try {
      await job(await getBridge(), rid);
      requests.current.delete(key);
    } catch (e) {
      setError(errorText(e, "Todoist") + ". Try again.");
    } finally {
      setPending("");
    }
  }
  function addChild() {
    const text = subtask?.trim();
    if (!text || moving) return;
    void write("child", text, async (b, requestId) => {
      const ids = await b.createSubtasks(task.id, [{ content: text, requestId, minutes: null }]);
      if (!ids.length) throw "bad_response";
      setSubtask(null);
      onChildrenChanged(ids[0], text);
      if (!ids[0]) setError("Subtask added. Close this view to refresh the list.");
    });
  }
  function post() {
    const text = draft.trim();
    if (!text || reading || moving || readError) return;
    void write("comment", text, async (b, rid) => {
      const item = await b.addComment(task.id, text, rid);
      setComments(old => [...old.filter(c => c.id !== item.id), item]);
      setDraft("");
    });
  }
  const save = () => {
    if (!valid || !dirty || !title.trim() || unsent) return;
    void write("save", JSON.stringify(patch), async (b, rid) => onSaved(await b.updateTask(task.id, patch, rid)));
  };
  const talking = talk || comments.length > 0 || !!draft || !!readError;
  const projectOptions = projects.map(p => ({ value: p.id, label: p.name }));
  return (
    <dialog ref={dialog} className="detail" aria-label="Task details" aria-modal="true"
      onCancel={e => { e.preventDefault(); close(); }}
      onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); }
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !confirm) { e.preventDefault(); save(); }
      }}
      onClick={e => { if (e.target === dialog.current) close(); }}>
      <div className="detail__frame">
        <div className="detail__tools">
          <button className="iconbtn" title="Delete task" aria-label="Delete task" disabled={locked || !!confirm} onClick={() => setConfirm("delete")}>
            <TrashIcon size={17} />
          </button>
          <button className="iconbtn" title="Close" aria-label="Close task" onClick={close} disabled={!!pending}>
            <XIcon size={17} />
          </button>
        </div>
        <div className="detail__body" inert={!!confirm}>
          <div className="detail__main">
            <div className="detail__name">
              <input type="checkbox" className={"tasks-row__check tasks-row__check--p" + priority}
                checked={false} aria-label="Complete task" disabled={locked || dirty || unsent} onChange={onComplete} />
              <textarea rows={1} aria-label="Task name" placeholder="Task name" ref={titleRef} maxLength={500}
                value={title} disabled={locked} onChange={e => setTitle(e.target.value.replace(/[\r\n]+/g, " "))}
                onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); save(); } }} />
            </div>
            <div className="detail__description">
              <textarea rows={1} placeholder="Add a description" aria-label="Description" maxLength={1000} value={description}
                ref={descriptionRef} onChange={e => setDescription(e.target.value)} disabled={locked} />
            </div>
            <section>
              <h3>Subtasks <span>{subtasks.length || ""}</span></h3>
              {subtasks.map(child => (
                <label className="detail__child" key={child.id}>
                  <input type="checkbox" checked={pending === child.id} className={"tasks-row__check tasks-row__check--p" + uiPriority(child.priority)}
                    disabled={locked || blocked.includes(child.id)} onChange={() => void write(child.id, "complete", async (b, rid) => {
                      await b.closeTask(child.id, rid);
                      onChildrenChanged(child.id);
                    })} />
                  {child.content}
                </label>
              ))}
              {subtask === null ? (
                <button className="detail__add" disabled={locked || moving} onClick={() => setSubtask("")}>
                  <PlusIcon size={17} />Add subtask
                </button>
              ) : (
                <form className="detail__sub" onSubmit={e => { e.preventDefault(); addChild(); }}>
                  <input autoFocus placeholder="Subtask name" aria-label="Subtask name" value={subtask} maxLength={500}
                    disabled={locked || moving} onChange={e => setSubtask(e.target.value)}
                    onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSubtask(null); } }} />
                  <button className="detail__quiet btn--sm" type="button" disabled={locked} onClick={() => setSubtask(null)}>Cancel</button>
                  <button className="detail__primary btn--sm" disabled={locked || moving || !subtask.trim()}>Add subtask</button>
                </form>
              )}
            </section>
            {!talking ? (
              <button className="detail__add detail__talk" disabled={locked || moving || reading} onClick={() => setTalk(true)}>
                <MessageSquareIcon size={17} />Add a comment
              </button>
            ) : <section>
              <h3>Comments <span>{comments.length || ""}</span></h3>
              {reading && <small role="status">Loading comments…</small>}
              {readError && <p role="alert">{readError}. <button className="tasks-link" onClick={() => setRefresh(n => n + 1)}>Retry</button></p>}
              {comments.map(c => (
                <div className="detail__comment" key={c.id}>
                  <time dateTime={c.postedAt}>{new Date(c.postedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
                  <div>{c.content || "Attachment"}</div>
                </div>
              ))}
              <form className="detail__post" onSubmit={e => { e.preventDefault(); post(); }}>
                <textarea aria-label="Comment" placeholder="Write a comment…" rows={2} value={draft} maxLength={1000} autoFocus={talk}
                  disabled={locked || moving || reading || !!readError} onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.stopPropagation(); e.preventDefault(); post();
                    }
                  }} />
                <button title="Post comment" aria-label="Post comment" disabled={locked || moving || reading || !!readError || !draft.trim()}>
                  <SendHorizontalIcon size={17} />
                </button>
              </form>
            </section>}
          </div>
          <aside>
            <fieldset disabled={locked}>
              <label className="detail__label" htmlFor="detail-project">Project</label>
              <Dropdown id="detail-project" disabled={unsent} ariaLabel="Project" options={projectOptions} value={project} onChange={setProject} placeholder="Choose project" />
              <TaskSchedule task={task} onChange={schedule} />
              <label className="detail__label" htmlFor="detail-priority">Priority</label>
              <div className="detail__priority">
                <span className={"prio-ring prio-ring--small prio-ring--p" + priority} aria-hidden="true" />
                <Dropdown id="detail-priority" ariaLabel="Priority" options={priorities} value={priority} onChange={setPriority} />
              </div>
            </fieldset>
          </aside>
        </div>
        {error && <p className="detail__error" role="alert">{error}</p>}
        {(confirm || dirty) && <footer>
          {confirm ? <>
            <span role="alert">{confirm === "delete" ? "Delete this task and its subtasks?" : "Discard unsaved changes?"}</span>
            <button className="detail__quiet btn--sm" onClick={() => setConfirm(null)}>Cancel</button>
            <button className="detail__danger btn--sm" onClick={confirm === "delete" ? onDelete : onClose}>{confirm === "delete" ? "Delete" : "Discard"}</button>
          </> : <>
            {moving && <small>Save the project change before adding subtasks or comments.</small>}
            {unsent && <small>Post or clear the draft before saving or moving this task.</small>}
            <button className="detail__quiet btn--sm" disabled={!!pending} onClick={close}>Cancel</button>
            <button className="detail__primary btn--sm" disabled={locked || !valid || !title.trim() || unsent} onClick={save}>
              {pending === "save" ? "Saving…" : "Save"}
            </button>
          </>}
        </footer>}
      </div>
    </dialog>
  );
}
