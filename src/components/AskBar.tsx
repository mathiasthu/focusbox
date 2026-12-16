import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TodayState } from "../hooks/useToday";
import { errorText, getBridge, newRequestId } from "../lib/todayBridge";
import {
  ASK_SCHEMA,
  QUICK_PROMPTS,
  askSystemPrompt,
  askUserPrompt,
  parseAnswer,
  quickQuestion,
  stillEligible,
  type AskAnswer,
  type AskStep,
  type QuickPrompt,
} from "../lib/todayAi";
import { remainingEvents, clockLabel } from "../lib/todayCalendar";
import { MODEL_IDS, type TodayModel } from "../lib/todaySettings";

const NOTE_KEY = "focusbox-ask-note-hidden";

interface Props {
  today: TodayState;
  model: TodayModel;
  onStart: (minutes: number | null, taskId: string) => void;
  onOpenSettings: () => void;
}

interface Turn {
  id: number;
  question: string;
  /** The task "Break this down" was asked about, fixed when asked (not the live Up next). */
  parent: { id: string; title: string } | null;
  answer: AskAnswer | null;
  error: string | null;
  busy: boolean;
}

/** Less room than this under the timer's buttons cuts the empty panel off; then it gets this much. */
const ROOM_NEEDED = 240;
const ROOM_WANTED = 300;

// The "Ask Focusbox" bar at the bottom of the timer column. Opens a small panel with
// quick prompts and Claude's answers. AI only suggests: the one write here is "Add as
// subtasks", and only when tapped.
export default function AskBar({ today, model, onStart, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  // "AI only suggests…": shown until dismissed once, then never again on this device.
  const [noteHidden, setNoteHidden] = useState(() => {
    try {
      return localStorage.getItem(NOTE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const hideNote = () => {
    setNoteHidden(true);
    try {
      localStorage.setItem(NOTE_KEY, "1");
    } catch {
      /* private mode: it just shows again next launch */
    }
  };
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const nextId = useRef(1);
  const upNext = today.current;
  const hasKey = !!today.status?.claude;
  const busy = turns.some((t) => t.busy);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault(); // used up here, so the left column's drawer stays open
        setOpen(false);
        inputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // The panel rises straight from the bar (CSS: bottom 8 px above it) and is capped to the
  // room between the bar and the timer's buttons, so it covers the Up next card but never the
  // timer or its Start / Pause / Reset; the list inside scrolls. (It used to be parked above
  // the timer buttons, which left it floating over the dial, far from the bar.) Plain CSS
  // can't size it: the buttons' position depends on the window height and the timer state.
  useLayoutEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    const panel = panelRef.current;
    const column = root?.closest<HTMLElement>(".app__focus");
    if (!root || !panel || !column) return;
    // Looked up on every fit: the controls move, and the timer may re-render around them.
    const fit = () => {
      const controls = column.querySelector<HTMLElement>(".timer__controls");
      if (!controls) return;
      // root is the .ask wrapper (padding included) and the panel's containing block.
      const panelBottom = root.getBoundingClientRect().top - 8;
      const ctl = controls.getBoundingClientRect();
      const floor = column.getBoundingClientRect().top + 72; // clear of the wordmark and gear
      // Room down to the timer's buttons; on a very short window it may reach over them
      // rather than shrink below a usable 200 px, but never past the wordmark.
      const room = Math.max(panelBottom - ctl.bottom - 8, 200);
      const cap = Math.max(panelBottom - floor, 160);
      panel.style.maxHeight = `min(62vh, 560px, ${Math.min(room, cap)}px)`;
    };
    // The controls can move without anything resizing the column (the Up next card above
    // them changes height, the column scrolls under the sticky bar), so watch every child
    // of the column, follow children that come and go, and refit on scroll. One fit a frame.
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fit();
      });
    };
    const ro = new ResizeObserver(schedule);
    const watch = () => {
      ro.disconnect();
      ro.observe(column);
      for (const child of Array.from(column.children)) ro.observe(child);
      const controls = column.querySelector<HTMLElement>(".timer__controls");
      if (controls?.parentElement) ro.observe(controls.parentElement); // presets come and go
    };
    const mo = new MutationObserver(() => {
      watch();
      schedule();
    });
    mo.observe(column, { childList: true }); // a swap inside one child resizes it, so the RO sees that
    // A short window has too little room there: scroll the column up until the panel fits
    // under the timer's buttons, and back again when it closes.
    const scrolledFrom = column.scrollTop;
    const buttons = column.querySelector<HTMLElement>(".timer__controls")?.getBoundingClientRect();
    const room = buttons ? root.getBoundingClientRect().top - 8 - buttons.bottom - 8 : Infinity;
    if (room < ROOM_NEEDED) column.scrollTop += ROOM_WANTED - room;
    const scrolledTo = column.scrollTop;
    fit();
    watch();
    column.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      column.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (column.scrollTop === scrolledTo) column.scrollTop = scrolledFrom;
    };
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [turns]);

  async function ask(question: string, parent: Turn["parent"] = null) {
    const q = question.trim();
    if (!q || busy) return;
    setOpen(true);
    setDraft("");
    const id = nextId.current++;
    setTurns((t) => [...t.slice(-5), { id, question: q, parent, answer: null, error: null, busy: true }]);
    const update = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const b = await getBridge();
      const ranked = today.ranked ?? [];
      // The prompt lists tasks in the card's order (three, then the rest), so "What now?"
      // agrees with the card's current task.
      const ordered = [...today.three.three, ...today.three.rest];
      const reply = await b.claude(
        MODEL_IDS[model],
        askSystemPrompt(),
        askUserPrompt(q, clockLabel(Date.now()), ordered, remainingEvents(today.events ?? [], Date.now())),
        ASK_SCHEMA,
        8000,
      );
      if (reply.stopReason === "refusal") {
        update({ busy: false, error: "Claude didn't answer that one." });
        return;
      }
      if (reply.stopReason === "max_tokens") {
        update({ busy: false, error: "The answer got cut off. Try a shorter question." });
        return;
      }
      const known = new Set(ranked.map((r) => r.task.id));
      const answer = parseAnswer(reply.text, known);
      update({ busy: false, answer, error: answer ? null : "Claude sent an empty answer." });
    } catch (e) {
      update({ busy: false, error: errorText(e) });
    }
  }

  function quick(q: QuickPrompt) {
    const parent = q === "Break this down" && upNext ? { id: upNext.task.id, title: upNext.title } : null;
    void ask(quickQuestion(q, upNext), parent);
  }

  return (
    <div className={`ask${open ? " ask--open" : ""}`} ref={rootRef}>
      {open && (
        <div className="ask__panel" role="dialog" aria-label="Ask Focusbox" ref={panelRef}>
          <div className="ask__head">
            <h2 className="ask__title">Ask Focusbox</h2>
            <span className="ask__meta">
              Claude {model === "sonnet" ? "Sonnet" : "Haiku"} · sees tasks + today's calendar
            </span>
            <button type="button" className="iconbtn ask__close" aria-label="Close" onClick={() => setOpen(false)}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <div className="ask__list" ref={listRef} aria-live="polite">
            {!hasKey && (
              <p className="ask__nokey">
                Add a Claude API key in Settings to ask Focusbox.{" "}
                <button type="button" className="ask__link" onClick={onOpenSettings}>
                  Open Settings
                </button>
              </p>
            )}
            {turns.map((t) => (
              <div key={t.id} className="ask__turn">
                <div className="ask__q">{t.question}</div>
                {t.busy && <div className="ask__thinking">Thinking…</div>}
                {t.error && <div className="ask__error">{t.error}</div>}
                {t.answer && (
                  <AnswerCard
                    answer={t.answer}
                    today={today}
                    parent={t.parent}
                    onStart={onStart}
                    onSomethingElse={() => void ask(`Something else, not "${t.answer?.title}".`)}
                  />
                )}
              </div>
            ))}
            {!noteHidden && (
              <div className="ask__note">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z" />
                </svg>
                <span>AI only suggests. Nothing changes in Todoist or your calendar until you tap a button.</span>
                <button type="button" className="iconbtn ask__note-close" aria-label="Got it, hide this note" title="Got it" onClick={hideNote}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            )}
          </div>
          <div className="ask__chips" role="group" aria-label="Quick questions">
            {QUICK_PROMPTS.map((q) => (
              <button key={q} type="button" className="ask__chip" disabled={busy || !hasKey} onClick={() => quick(q)}>
                {q}
              </button>
            ))}
          </div>
        </div>
      )}
      <form
        className="ask__bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (hasKey) void ask(draft);
          else setOpen(true);
        }}
      >
        <label htmlFor="ask-input" className="visually-hidden">
          Ask Focusbox
        </label>
        <input
          id="ask-input"
          ref={inputRef}
          className="ask__input"
          placeholder="Ask Focusbox about today…"
          value={draft}
          autoComplete="off"
          maxLength={500}
          onFocus={() => setOpen(true)}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="ask__send" aria-label="Ask" disabled={busy}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </form>
    </div>
  );
}

function AnswerCard({
  answer,
  today,
  parent,
  onStart,
  onSomethingElse,
}: {
  answer: AskAnswer;
  today: TodayState;
  parent: Turn["parent"];
  onStart: (minutes: number | null, taskId: string) => void;
  onSomethingElse: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [steps, setSteps] = useState<AskStep[]>(answer.steps);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  // Subtasks go under the task the answer names, or the one "Break this down" was asked
  // about. Never under whatever happens to be Up next now.
  const parentId = answer.taskId || parent?.id || "";
  const parentTitle =
    today.ranked?.find((r) => r.task.id === parentId)?.title ??
    (parent?.id === parentId ? parent.title : today.tasks().find((t) => t.id === parentId)?.content) ??
    "";
  const canAdd = answer.kind === "steps" && !!parentId && stillEligible(today.tasks(), parentId);

  async function addSubtasks() {
    const items = steps
      .map((s) => ({ content: s.text.trim(), minutes: s.minutes > 0 ? s.minutes : null, requestId: newRequestId() }))
      .filter((s) => s.content);
    if (!items.length || adding) return;
    setAdding(true);
    try {
      const b = await getBridge();
      const n = await b.addSubtasks(parentId, items);
      setAdded(n === items.length ? `Added ${n} subtasks to Todoist.` : `Added ${n} of ${items.length}. The rest failed.`);
      setEditing(false);
    } catch (e) {
      setAdded(`Couldn't add them: ${errorText(e)}`);
    } finally {
      setAdding(false);
    }
  }

  if (answer.kind === "text") {
    return (
      <div className="ask__card">
        {answer.title && <span className="ask__card-title">{answer.title}</span>}
        <p className="ask__card-body">{answer.body}</p>
      </div>
    );
  }

  if (answer.kind === "do") {
    const mins = answer.minutes > 0 ? answer.minutes : null;
    return (
      <div className="ask__card">
        <span className="upnext__label">Do this</span>
        <span className="ask__card-title">{answer.title}</span>
        {answer.body && <p className="ask__card-body">{answer.body}</p>}
        <div className="upnext__actions">
          <button
            type="button"
            className="upnext__btn upnext__btn--primary"
            onClick={() => onStart(mins, answer.taskId)}
          >
            {mins ? `Start ${mins} min` : "Start"}
          </button>
          <button type="button" className="upnext__btn" onClick={onSomethingElse}>
            Something else
          </button>
        </div>
      </div>
    );
  }

  const label = answer.kind === "plan" ? "Plan" : `${steps.length} steps`;
  return (
    <div className="ask__card">
      <span className="upnext__label">{label}</span>
      {answer.title && <span className="ask__card-title ask__card-title--small">{answer.title}</span>}
      {editing ? (
        <ol className="ask__steps ask__steps--edit">
          {steps.map((s, i) => (
            <li key={i}>
              <input
                className="account__input ask__step-input"
                value={s.text}
                aria-label={`Step ${i + 1}`}
                maxLength={200}
                onChange={(e) => setSteps((all) => all.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
              />
            </li>
          ))}
        </ol>
      ) : (
        <ol className="ask__steps">
          {steps.map((s, i) => (
            <li key={i}>
              {s.text}
              {s.minutes > 0 && <span className="ask__step-min"> · {s.minutes} min</span>}
            </li>
          ))}
        </ol>
      )}
      {answer.body && <p className="ask__card-body">{answer.body}</p>}
      {canAdd && !added && parentTitle && <span className="ask__under">Under: {parentTitle}</span>}
      {canAdd && !added && (
        <div className="upnext__actions">
          <button type="button" className="upnext__btn upnext__btn--dark" onClick={() => void addSubtasks()} disabled={adding}>
            {adding ? "Adding…" : "Add as subtasks"}
          </button>
          {!editing && (
            <button type="button" className="upnext__btn" onClick={() => setEditing(true)}>
              Edit first
            </button>
          )}
        </div>
      )}
      {added && <p className="ask__done" role="status">{added}</p>}
    </div>
  );
}
