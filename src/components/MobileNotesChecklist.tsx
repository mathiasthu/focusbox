import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type FormEvent, type KeyboardEvent, type ReactNode,
} from "react";
import { appendNoteItem, noteChecklistItems, noteForUndo, setNoteItemDone } from "../lib/mobileNotes";
import { isDone, liveHabits, sortHabits, streak, type Habit } from "../lib/habits";
import { keepPhoneView, takePhoneView } from "../lib/webUpdates";
import type { NotesDoc } from "../lib/store";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, PlusIcon, SearchIcon, SettingsIcon, UndoIcon, XIcon } from "./icons";
import PhoneFilter, { type Filter } from "./PhoneFilter";
import MobileNoteRow from "./MobileNoteRow";
import "./MobileNotesChecklist.css";

interface PhoneTracker {
  habits: Habit[];
  today: string;
  pendingIds: ReadonlySet<string>;
  onToggle: (habit: Habit) => void;
}

function PhoneHabits({ habits, today, onToggle, open, onExpand }: {
  habits: Habit[];
  today: string;
  onToggle: PhoneTracker["onToggle"];
  open: boolean;
  onExpand: () => void;
}) {
  const done = habits.filter((h) => isDone(h, today)).length;
  return (
    <section className="phone-habits" aria-label="Habits">
      <button type="button" className="phone-habits__title" aria-expanded={open} onClick={onExpand}>
        Habits <ChevronDownIcon size={18} strokeWidth={2.3} />
        <small>{done} of {habits.length} today</small>
      </button>
      {open && habits.map((habit) => {
        const days = streak(habit, today);
        return (
          <button key={habit.id} type="button" className="phone-habits__item"
            aria-pressed={isDone(habit, today)} onClick={() => onToggle(habit)}>
            <span className="mobile-notes__tick"><CheckIcon size={16} strokeWidth={2.9} /></span>
            <span>{habit.name}</span>
            {days > 1 && <small>{days} days</small>}
          </button>
        );
      })}
    </section>
  );
}

interface Props {
  tracker?: PhoneTracker;
  doc: NotesDoc;
  /** Only apply an edit if the document it was made against is still current. */
  onChange: (expected: NotesDoc, next: NotesDoc) => boolean;
  onOpenSettings: () => void;
  draftCache: { text: string };
  settingsOpen: boolean;
  notice?: ReactNode;
  saveNotice?: ReactNode;
}

interface Edit {
  before: NotesDoc;
  after: NotesDoc;
  added?: string;
}

export default function MobileNotesChecklist({
  doc, onChange, onOpenSettings, settingsOpen, draftCache, notice, saveNotice, tracker,
}: Props) {
  const [draft, setDraft] = useState(draftCache.text);
  const [initialView] = useState(takePhoneView);
  const [habitsOpen, setHabitsOpen] = useState(initialView.habitsOpen);
  const [adding, setAdding] = useState(Boolean(draftCache.text));
  const [query, setQuery] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>(initialView.filter);
  const [last, setLast] = useState<Edit | null>(null);
  const [changed, setChanged] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const revealEnd = useRef(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(settingsOpen);
  const focusIndex = useRef<number | null>(null);
  const searching = query !== null;
  const habits = useMemo(() => tracker
    ? sortHabits(liveHabits(tracker.habits)).filter((h) => !tracker.pendingIds.has(h.id))
    : [], [tracker?.habits, tracker?.pendingIds]);
  const showHabits = !searching && tracker && habits.length > 0;
  const items = useMemo(() => noteChecklistItems(doc), [doc]);
  const remaining = items.filter((item) => !item.done).length;
  const needle = query?.trim().toLowerCase();
  const active = searching ? "All" : filter;
  const visible = items.filter((item) => needle
    ? item.text.toLowerCase().includes(needle)
    : active === "All" || item.done === (active === "Done"));

  useLayoutEffect(() => {
    draftCache.text = draft;
  }, [draft, draftCache]);

  useLayoutEffect(() => {
    if (wasOpen.current && !settingsOpen) settingsButton.current?.focus({ preventScroll: true });
    wasOpen.current = settingsOpen;
  }, [settingsOpen]);

  // iOS can pan the visual viewport without resizing the page when the keyboard opens.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const page = root.current;
    if (!viewport || !page) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      page.style.height = viewport.height + "px";
      page.style.top = viewport.offsetTop + "px";
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);

  useLayoutEffect(() => {
    if (adding) input.current?.focus({ preventScroll: true });
    if (searching) search.current?.focus({ preventScroll: true });
  }, [adding, searching]);

  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [query, filter]);

  useLayoutEffect(() => {
    if (body.current && initialView.scrollTop) body.current.scrollTop = initialView.scrollTop;
  }, [initialView]);

  useLayoutEffect(() => keepPhoneView(() => adding || searching ? null : {
    filter, habitsOpen, scrollTop: body.current?.scrollTop ?? 0,
  }));

  const saveFailed = Boolean(saveNotice);
  useLayoutEffect(() => {
    if (focusIndex.current !== null && body.current) {
      const rows = body.current.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
      (rows[Math.min(focusIndex.current, rows.length - 1)] ?? addButton.current)?.focus();
      focusIndex.current = null;
    }
    // A failed write makes the list shorter when the retry message appears.
    if (body.current && (revealEnd.current || (saveFailed && last?.added))) {
      body.current.scrollTop = body.current.scrollHeight;
      revealEnd.current = false;
    }
  }, [doc, last, saveFailed]);

  useEffect(() => {
    if (last && last.after !== doc) setLast(null);
  }, [last, doc]);

  function commit(next: NotesDoc, added?: string) {
    if (doc === next) return false;
    const accepted = onChange(doc, next);
    setChanged(!accepted);
    if (accepted) setLast({ before: doc, after: next, added });
    return accepted;
  }

  function undo() {
    const before = noteForUndo(doc, last);
    if (!last || before === undefined) return;
    if (!onChange(doc, before)) {
      setChanged(true);
      return;
    }
    setChanged(false);
    setLast(null);
    if (last.added && !draft.trim()) {
      setDraft(last.added);
      setQuery(null);
      setAdding(true);
      input.current?.focus({ preventScroll: true });
    }
  }

  function closeInput() {
    setAdding(false);
    requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
  }

  function add() {
    if (!draft.trim()) return closeInput();
    if (!commit(appendNoteItem(doc, draft), draft)) return;
    revealEnd.current = true;
    if (filter === "Done") setFilter("Open");
    setDraft("");
    input.current?.focus({ preventScroll: true });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    add();
  }

  function onDraftKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") closeInput();
    else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      add();
    }
  }

  function toggleSearch() {
    setAdding(false);
    setQuery(searching ? null : "");
    if (searching) findButton.current?.focus({ preventScroll: true });
  }

  const count = remaining ? remaining + " left" : items.length ? "All done" : "0 left";
  const empty = !items.length ? "No list items in Notes yet."
    : searching ? "No matching items."
    : filter === "Done" ? "Nothing checked off yet." : "All caught up.";

  const heading = (
    <div className="mobile-notes__heading">
      {searching ? (
        <input ref={search} type="search" aria-label="Search Notes" placeholder="Search Notes"
          value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) toggleSearch(); }} />
      ) : (
        <>
          <h1>Notes</h1>
          <span>{count}</span>
        </>
      )}
    </div>
  );

  return (
    <div className="mobile-notes" ref={root} inert={settingsOpen}>
      <header className="mobile-notes__header">
        <span className="mobile-notes__brand">
          <span aria-hidden="true" className="mobile-notes__mark" />focusbox
        </span>
        <div className="mobile-notes__actions">
          {last?.after === doc && (
            <button type="button" className="mobile-notes__glass" aria-label="Undo" onClick={undo}>
              <UndoIcon size={20} />
            </button>
          )}
          <button type="button" className="iconbtn" ref={settingsButton} aria-label="Settings" onClick={onOpenSettings}>
            <SettingsIcon size={20} />
          </button>
          <button type="button" className="mobile-notes__glass" ref={findButton}
            aria-label={searching ? "Close search" : "Find an item"} onClick={toggleSearch}>
            {searching ? <XIcon size={21} /> : <SearchIcon size={20} strokeWidth={2.2} />}
          </button>
        </div>
      </header>

      {!showHabits && heading}
      <span className="visually-hidden" role="status">
        {searching ? visible.length + (visible.length === 1 ? " matching item" : " matching items") : count}
      </span>

      {saveNotice}
      <div className={showHabits ? "mobile-notes__body mobile-notes__flow" : "mobile-notes__body"} ref={body}>
        {notice}
        {changed && <p role="alert">Notes changed on another screen. Try again.</p>}
        {showHabits && (
          <>
            <PhoneHabits habits={habits} today={tracker.today} onToggle={tracker.onToggle}
              open={habitsOpen} onExpand={() => setHabitsOpen(!habitsOpen)} />
            {heading}
          </>
        )}
        {!visible.length ? <p className="mobile-notes__empty">{empty}</p> : (
          <ul className="mobile-notes__list">
            {visible.map((item, index) => (
              <li key={item.path.join("-")}>
                <MobileNoteRow
                  doc={doc}
                  item={item}
                  onToggle={() => {
                    if (!commit(setNoteItemDone(doc, item.path, !item.done))) return;
                    if (active !== "All" && document.activeElement?.matches(".mobile-notes__row:focus-visible")) {
                      focusIndex.current = index;
                    }
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {adding ? (
        <form className="mobile-notes__dock" onSubmit={submit}>
          <div className="mobile-notes__glass mobile-notes__entry">
            <textarea ref={input} rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
              autoComplete="off" enterKeyHint="done" aria-label="Add to Notes"
              placeholder="Add to Notes" onKeyDown={onDraftKey} />
          </div>
          {draft.trim() ? (
            <button type="submit" className="mobile-notes__glass mobile-notes__primary" aria-label="Add item"
              onPointerDown={(e) => e.preventDefault()}>
              <ArrowUpIcon size={31} strokeWidth={2.2} />
            </button>
          ) : (
            <button type="button" className="mobile-notes__glass" aria-label="Close input" onClick={closeInput}>
              <XIcon size={25} />
            </button>
          )}
        </form>
      ) : (
        <div className="mobile-notes__dock">
          <PhoneFilter value={active} onSelect={(name) => { setQuery(null); setFilter(name); }} />
          <button type="button" ref={addButton} className="mobile-notes__glass mobile-notes__primary"
            aria-label="New item" onClick={() => { setQuery(null); setAdding(true); }}>
            <PlusIcon size={24} strokeWidth={2.15} />
          </button>
        </div>
      )}
    </div>
  );
}
