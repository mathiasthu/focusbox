import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TodayState } from "../hooks/useToday";
import { errorText, getBridge, newRequestId } from "../lib/todayBridge";
import {
  ASK_SCHEMA,
  QUICK_PROMPTS,
  askSystemPrompt,
  askUserPrompt,
  asksForNotes,
  parseAnswer,
  quickQuestion,
  stillEligible,
  type AskAnswer,
  type AskExchange,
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
  /** Put lines in the notes; returns the undo (false = the list was changed since), or null when it failed. */
  onAddNotes: (lines: string[]) => (() => boolean) | null;
  /** A chat is on screen: the timer column makes room for it. */
  onChatting: (on: boolean) => void;
}

/** What happened to the lines Ask put in the notes. */
interface NotesWrite {
  state: "offered" | "added" | "undone" | "changed" | "failed";
  undo: (() => boolean) | null;
}

interface Turn {
  id: number;
  question: string;
  /** The task "Break this down" was asked about, fixed when asked (not the live Up next). */
  parent: { id: string; title: string } | null;
  answer: AskAnswer | null;
  error: string | null;
  busy: boolean;
  notes: NotesWrite | null;
}

/** Questions kept in the chat; "New chat" clears them. */
const MAX_TURNS = 30;

// The "Ask Focusbox" bar at the bottom of the timer column. Opens a small box with quick
// questions; the first question turns it into a chat under the timer. Its size is all CSS
// (.ask--chat and .app__focus--chat), so nothing that happens elsewhere can resize it.
// AI only suggests. Two writes: "Add as subtasks", when tapped, and lines in the notes,
// with an undo: straight away when the typed question asks for that, else when tapped.
export default function AskBar({ today, model, onStart, onOpenSettings, onAddNotes, onChatting }: Props) {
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
  const scrolledFrom = useRef(0);
  const openChat = () => {
    if (!open) scrolledFrom.current = rootRef.current?.closest<HTMLElement>(".app__focus")?.scrollTop ?? 0;
    setOpen(true);
  };
  const nextId = useRef(1);
  // Goes up with every "New chat": an answer still on its way for the old one is dropped.
  const chat = useRef(0);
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

  const chatting = open && turns.length > 0;
  useLayoutEffect(() => {
    onChatting(chatting);
    return () => onChatting(false);
  }, [chatting, onChatting]);

  // With nothing asked yet the box only covers things: a click elsewhere puts it away.
  useEffect(() => {
    if (!open || chatting) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, chatting]);

  // The timer moves aside and the cards hide while chatting, which drops the column's
  // scroll position: put it back when the chat closes.
  useLayoutEffect(() => {
    const column = rootRef.current?.closest<HTMLElement>(".app__focus");
    if (!chatting || !column) return;
    return () => {
      requestAnimationFrame(() => {
        column.scrollTop = scrolledFrom.current;
      });
    };
  }, [chatting]);

  // The newest question goes to the top of the list, so a long answer is read from its start.
  const lastTurn = turns[turns.length - 1];
  useEffect(() => {
    const list = listRef.current;
    const last = list && Array.from(list.querySelectorAll<HTMLElement>(".ask__turn")).pop();
    if (list && last) list.scrollTop += last.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
  }, [open, lastTurn?.id, lastTurn?.busy]);

  function newChat() {
    chat.current++;
    setTurns([]);
    setDraft("");
    inputRef.current?.focus();
  }

  function writeNotes(answer: AskAnswer): NotesWrite {
    const undo = onAddNotes(answer.steps.map((s) => s.text));
    return { state: undo ? "added" : "failed", undo };
  }

  function addNotes(turn: Turn) {
    if (!turn.answer) return;
    const notes = writeNotes(turn.answer);
    setTurns((ts) => ts.map((t) => (t.id === turn.id ? { ...t, notes } : t)));
  }

  function undoNotes(turn: Turn) {
    const state = turn.notes?.undo?.() ? "undone" : "changed";
    setTurns((ts) => ts.map((t) => (t.id === turn.id ? { ...t, notes: { state, undo: null } } : t)));
  }

  /** `typed`: the user's own words. Quick questions carry task titles, so they don't count. */
  async function ask(question: string, parent: Turn["parent"] = null, typed = false) {
    const q = question.trim();
    if (!q || busy) return;
    openChat();
    setDraft("");
    const id = nextId.current++;
    const asked = chat.current;
    const past: AskExchange[] = turns.map((t) => ({ question: t.question, answer: t.answer }));
    setTurns((t) => [...t.slice(1 - MAX_TURNS), { id, question: q, parent, answer: null, error: null, busy: true, notes: null }]);
    const update = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const b = await getBridge();
      const ranked = today.ranked ?? [];
      // The prompt lists tasks in the card's order (three, then the rest), so "What now?"
      // agrees with the card's current task.
      const ordered = [...today.three.three, ...today.three.rest];
      const prompt = askUserPrompt(q, clockLabel(Date.now()), ordered, remainingEvents(today.events ?? [], Date.now()), past);
      const known = new Set(ranked.map((r) => r.task.id));
      const send = (p: string) => b.claude(MODEL_IDS[model], askSystemPrompt(), p, ASK_SCHEMA, 8000);
      let reply = await send(prompt);
      let answer = parseAnswer(reply.text, known);
      // Now and then the reply is only a heading, or nothing. Ask once more before showing that.
      if (reply.stopReason === "end_turn" && (!answer || answer.thin) && asked === chat.current) {
        const again = await send(`${prompt}\n\nYour last reply had no answer in it. Put the answer itself in body.`);
        const better = parseAnswer(again.text, known);
        if (better) {
          reply = again;
          answer = better;
        }
      }
      if (asked !== chat.current) return; // "New chat" was pressed meanwhile
      if (reply.stopReason === "refusal") {
        update({ busy: false, error: "Claude didn't answer that one." });
        return;
      }
      if (reply.stopReason === "max_tokens") {
        update({ busy: false, error: "The answer got cut off. Try a shorter question." });
        return;
      }
      let notes: NotesWrite | null = null;
      if (answer?.kind === "notes") {
        notes = typed && asksForNotes(q) ? writeNotes(answer) : { state: "offered", undo: null };
      }
      update({ busy: false, answer, notes, error: answer ? null : "Claude sent an empty answer. Try asking again." });
    } catch (e) {
      update({ busy: false, error: errorText(e) });
    }
  }

  function quick(q: QuickPrompt) {
    const parent = q === "Break this down" && upNext ? { id: upNext.task.id, title: upNext.title } : null;
    void ask(quickQuestion(q, upNext), parent);
  }

  return (
    <div className={`ask${open ? " ask--open" : ""}${chatting ? " ask--chat" : ""}`} ref={rootRef}>
      {open && (
        <div className="ask__panel" role="dialog" aria-label="Ask Focusbox" >
          <div className="ask__head">
            <h2 className="ask__title">Ask Focusbox</h2>
            <span className="ask__meta">
              Claude {model === "sonnet" ? "Sonnet" : "Haiku"} · sees tasks + today's calendar
            </span>
            {turns.length > 0 && (
              <button type="button" className="btn btn--sm ask__new" onClick={newChat}>
                New chat
              </button>
            )}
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
                    notes={t.notes}
                    onAddNotes={() => addNotes(t)}
                    onUndoNotes={() => undoNotes(t)}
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
          if (hasKey) void ask(draft, null, true);
          else openChat();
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
          onFocus={openChat}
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

const NOTES_LABEL: Record<NotesWrite["state"], string> = {
  offered: "For your notes",
  added: "Added to your notes",
  undone: "Removed from your notes",
  changed: "Still in your notes",
  failed: "Couldn't add this to your notes",
};

function AnswerCard({
  answer,
  today,
  parent,
  notes,
  onStart,
  onAddNotes,
  onUndoNotes,
  onSomethingElse,
}: {
  answer: AskAnswer;
  today: TodayState;
  parent: Turn["parent"];
  notes: NotesWrite | null;
  onStart: (minutes: number | null, taskId: string) => void;
  onAddNotes: () => void;
  onUndoNotes: () => void;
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

  if (answer.kind === "notes") {
    return (
      <div className="ask__card">
        <span className="upnext__label">{NOTES_LABEL[notes?.state ?? "failed"]}</span>
        <ul className="ask__steps">
          {answer.steps.map((s, i) => (
            <li key={i}>{s.text}</li>
          ))}
        </ul>
        {notes?.state === "changed" && (
          <p className="ask__card-body">You changed that list since, so it was left alone. Remove it in the notes.</p>
        )}
        {notes?.state === "offered" && (
          <div className="upnext__actions">
            <button type="button" className="upnext__btn upnext__btn--dark" onClick={onAddNotes}>
              Add to notes
            </button>
          </div>
        )}
        {notes?.state === "added" && (
          <div className="upnext__actions">
            <button type="button" className="upnext__btn" onClick={onUndoNotes}>
              Undo
            </button>
          </div>
        )}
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

  // A plan's own heading says enough ("Today's plan" under "Plan" said it twice).
  const label = answer.kind === "plan" ? (answer.title ? "" : "Plan") : `${steps.length} steps`;
  return (
    <div className="ask__card">
      {label && <span className="upnext__label">{label}</span>}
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
