import { useEffect, useRef, useState } from "react";
import { CONNECT_BOXES, errorText, getBridge, GOOGLE_UNAVAILABLE, type TodayBridge, type TodayStatus } from "../lib/todayBridge";
import { getFirstProjects, storeFirstProjects, withFirstProject, withoutFirstProject, type DayStyle, type NotesMode, type TodayModel } from "../lib/todaySettings";
import { NO_FIRST, type FirstProjects } from "../lib/todayRank";
import Dropdown from "./Dropdown";
import { GoogleAskText } from "./GoogleAsk";
import { Chip } from "./FocusGuardSettings";
import CalendarTargetSetting from "./CalendarTargetSetting";
import ICloudSetting from "./ICloudSetting";
import { canEditSource } from "../lib/calendarSources";
import { PLAN_GOOGLE_LIMIT } from "../lib/planTexts";

interface Props {
  enabled: boolean;
  onEnabledChange: (on: boolean) => void;
  model: TodayModel;
  onModelChange: (m: TodayModel) => void;
  /** Topic labels over the Tasks tab (Claude Haiku). */
  topicsOn: boolean;
  onTopicsChange: (on: boolean) => void;
  notesMode: NotesMode;
  /** "Looks right" exists only in the classic look. */
  classic: boolean;
  onNotesModeChange: (m: NotesMode) => void;
  /** The day beside the button, in the new look only. */
  dayStyle: DayStyle;
  onDayStyleChange: (s: DayStyle) => void;
  askOn: boolean;
  onAskChange: (on: boolean) => void;
  /** The projects of the tasks in Todoist, by name. */
  projectNames: () => string[];
  /** "Projects that go first" changed: sort the tasks again. */
  onFirstChange: () => void;
  /** Settings was opened to connect iCloud: go to its fields. */
  atICloud: boolean;
  /** A key or connection changed: the Today view should fetch again. */
  onConnectionsChanged: (kind: "todoist" | "claude" | "google" | "icloud") => void;
}

const KEY_MESSAGES: Record<string, string> = {
  ok: "Connected",
  invalid: "Invalid key",
  offline: "Offline, saved",
};

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`segmented__opt${value === o.value ? " segmented__opt--active" : ""}`}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A password field that sends the value to Rust once and never shows it again. */
function KeyField({
  label,
  saved,
  placeholder,
  onSave,
  onRemove,
  hint,
  note,
}: {
  label: string;
  saved: boolean;
  placeholder: string;
  onSave: (v: string) => Promise<string>;
  onRemove: () => Promise<void>;
  hint: string;
  /** A line of its own under the hint. */
  note?: string;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await onSave(draft);
      setMessage(KEY_MESSAGES[r] ?? r);
      if (r !== "invalid") setDraft("");
    } catch (e) {
      setMessage(`Couldn't save the key: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMessage(null);
    try {
      await onRemove();
      setMessage("Removed");
    } catch (e) {
      setMessage(`Couldn't remove the key: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="today-settings__key">
      <span className="setting__label">{label}</span>
      <div className="account__row guard-settings__keyrow">
        <input
          className="account__input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={saved ? "Paste a new key to replace it" : placeholder}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft.trim() && !busy) void save();
          }}
          aria-label={label}
        />
        <button
          type="button"
          className="account__btn account__btn--primary"
          disabled={busy || !draft.trim()}
          onClick={() => void save()}
        >
          Save
        </button>
        {saved && (
          <button type="button" className="account__btn" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
        )}
      </div>
      <span className={`account__status${message === "Invalid key" ? " account__status--error" : ""}`}>
        {message ?? (saved ? "Key saved" : "No key saved")}
      </span>
      <span className="setting__hint">{hint}</span>
      {note && <span className="setting__hint">{note}</span>}
    </div>
  );
}

function GoogleRow({ status, onChanged }: { status: TodayStatus; onChanged: (kind: "google") => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const connectSeq = useRef(0);
  const connectButton = useRef<HTMLButtonElement>(null);

  // Not blocked while waiting: if the sign-in tab was closed, Connect again opens a new
  // one and the old wait ends ("cancelled", ignored here).
  const [asking, setAsking] = useState(false);
  async function connect() {
    const my = ++connectSeq.current;
    setAsking(false);
    setWaiting(true);
    setMessage("Finish signing in to Google in your browser…");
    try {
      const b = await getBridge();
      const r = await b.googleConnect();
      if (my !== connectSeq.current || r === "cancelled") return;
      setMessage(
        r === "ok"
          ? null
          : r === "denied"
            ? "Google access wasn't given"
            : r === "partial"
              ? CONNECT_BOXES
              : r === "timeout"
                ? "Timed out. Try again"
                : GOOGLE_UNAVAILABLE,
      );
      onChanged("google");
    } catch (e) {
      if (my === connectSeq.current) setMessage(`Couldn't connect: ${errorText(e)}`);
    } finally {
      if (my === connectSeq.current) setWaiting(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      const b = await getBridge();
      await b.googleDisconnect();
      setMessage("Disconnected");
      onChanged("google");
    } catch (e) {
      setMessage(`Couldn't disconnect: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const state = status.google;
  const hint =
    state === "reconnect"
      ? "Google signed Focusbox out. Sign in again to see today's events."
      : state === "connected" && !status.canEdit
        ? "Today's events in the day column. To add, move or delete events from Focusbox, disconnect and connect again."
        : "Today's events in the day column. Click one for details, drag it to move it, or drag on empty time to add one.";

  return (
    <div className="today-settings__row">
      <div className="today-settings__text">
        <span className="setting__label">Google Calendar</span>
        <span className="setting__hint">{hint}</span>
        {(state === "disconnected" || state === "reconnect") && <span className="setting__hint">{PLAN_GOOGLE_LIMIT}</span>}
      </div>
      {state === "connected" ? (
        <div className="today-settings__actions">
          <span className="today-settings__ok today-settings__account">
            {status.googleEmail ? `Connected as ${status.googleEmail}` : "Connected"}
          </span>
          <button type="button" className="account__btn" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </button>
        </div>
      ) : state === "unavailable" ? (
        <button type="button" className="account__btn today-settings__unavailable" disabled>
          {GOOGLE_UNAVAILABLE}
        </button>
      ) : (
        !asking && (
          <button
            ref={connectButton}
            type="button"
            className="account__btn account__btn--primary"
            disabled={busy}
            onClick={() => (waiting ? void connect() : setAsking(true))}
          >
            {waiting ? "Open Google again" : state === "reconnect" ? "Reconnect" : "Connect"}
          </button>
        )
      )}
      {asking && (state === "disconnected" || state === "reconnect") && (
        <GoogleAskText
          onContinue={() => void connect()}
          onCancel={() => {
            setAsking(false);
            requestAnimationFrame(() => connectButton.current?.focus({ preventScroll: true }));
          }}
        />
      )}
      {message && <span className="account__status today-settings__msg">{message}</span>}
    </div>
  );
}

// "New events go to": only while a calendar that can be edited is connected.
function CalendarTarget() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let alive = true;
    void getBridge()
      .then((b) => b.status())
      .then((st) => alive && setShow(canEditSource(st, "google") || canEditSource(st, "icloud")))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return show ? <CalendarTargetSetting /> : null;
}

/** "Projects that go first". Picked from Todoist's own names, so a typing mistake can't leave one out.
 *  Read from the storage at every change: the first load of the tasks may have written it meanwhile. */
function FirstProjectsSetting({ first, onChange, names }: { first: FirstProjects; onChange: (next: FirstProjects) => void; names: () => string[] }) {
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState("");
  // Read at every draw: Todoist may answer after the list was opened.
  const free = adding ? names().filter((n) => !first.names.includes(n)) : null;
  const pick = free?.includes(chosen) ? chosen : (free?.[0] ?? "");
  return (
    <div className="setting setting--col">
      <div className="setting__row">
        <span className="setting__label">Projects that go first</span>
        {free === null && (
          <button type="button" className="account__btn" onClick={() => setAdding(true)}>
            Add project
          </button>
        )}
      </div>
      {free !== null &&
        (free.length === 0 ? (
          <span className="setting__hint">{first.names.length ? "No other projects with tasks in Todoist." : "No projects to pick yet. They appear once your Todoist tasks have loaded."}</span>
        ) : (
          <div className="account__row guard-settings__keyrow">
            <Dropdown ariaLabel="Todoist projects" value={pick} options={free.map((n) => ({ value: n, label: n }))} onChange={setChosen} />
            <button
              type="button"
              className="account__btn account__btn--primary"
              onClick={() => {
                onChange(withFirstProject(getFirstProjects() ?? NO_FIRST, pick));
                setAdding(false);
              }}
            >
              Add
            </button>
            <button type="button" className="account__btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        ))}
      {first.names.length > 0 && (
        <div className="guard-chips">
          {first.names.map((n) => (
            <Chip key={n} label={n} onRemove={() => onChange(withoutFirstProject(getFirstProjects() ?? NO_FIRST, n))} />
          ))}
        </div>
      )}
      <span className="setting__hint">Projects from Todoist. Their tasks come first when the priority is the same.</span>
    </div>
  );
}

// Settings → "Today": the switch and the model. It is Off by default (like the habit
// tracker); with it Off nothing below the switch renders.
export default function TodaySettings({
  enabled,
  onEnabledChange,
  model,
  onModelChange,
  topicsOn,
  onTopicsChange,
  notesMode,
  classic,
  onNotesModeChange,
  dayStyle,
  onDayStyleChange,
  askOn,
  onAskChange,
  projectNames,
  onFirstChange,
}: Props) {
  const [first, setFirst] = useState<FirstProjects>(() => getFirstProjects() ?? NO_FIRST);
  return (
    <>
      <div className="setting setting--col">
        <div className="setting__row">
          <span className="setting__label">Today view</span>
          <Segmented
            label="Today view"
            value={enabled ? "on" : "off"}
            options={[
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(v) => onEnabledChange(v === "on")}
          />
        </div>
        <span className="setting__hint">
          {classic
            ? "Three suggested tasks from Todoist under the timer, today's calendar on the left, and Ask Claude."
            : "Your next task from Todoist beside the button, today's calendar on the left, and Ask Claude."}
        </span>
      </div>
      {enabled && (
        <>
          {classic && <div className="setting setting--col">
            <div className="setting__row">
              <span className="setting__label">"Looks right" adds to notes</span>
              <Segmented
                label="What Looks right adds to the notes"
                value={notesMode}
                options={[
                  { value: "steps", label: "Tasks + steps" },
                  { value: "tasks", label: "Tasks" },
                  { value: "off", label: "Nothing" },
                ]}
                onChange={onNotesModeChange}
              />
            </div>
            <span className="setting__hint">
              Steps are written by Claude and also become subtasks in Todoist. With the other two, nothing is added
              to Todoist.
            </span>
          </div>}
          {!classic && <div className="setting setting--col">
            <div className="setting__row">
              <span className="setting__label">Calendar style</span>
              <Segmented
                label="Calendar style"
                value={dayStyle}
                options={[
                  { value: "boxes", label: "Boxes" },
                  { value: "list", label: "Simple list" },
                ]}
                onChange={onDayStyleChange}
              />
            </div>
            <span className="setting__hint">
              {dayStyle === "list"
                ? "What's next and when, without lengths."
                : "How long everything takes, and the free time in between."}
            </span>
          </div>}
          <div className="setting setting--col">
            <div className="setting__row">
              <span className="setting__label">Ask Claude</span>
              <Segmented
                label="Ask Claude"
                value={askOn ? "on" : "off"}
                options={[
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => onAskChange(v === "on")}
              />
            </div>
            <span className="setting__hint">{classic ? "The chat bar under the timer." : "The speech bubble at the top."} Off hides it completely.</span>
          </div>
          <div className="setting">
            <span className="setting__label">Claude model</span>
            <Segmented
              label="Claude model"
              value={model}
              options={[
                { value: "haiku", label: "Haiku · fast" },
                { value: "sonnet", label: "Sonnet · smarter" },
              ]}
              onChange={onModelChange}
            />
          </div>
          <FirstProjectsSetting
            first={first}
            names={projectNames}
            onChange={(next) => {
              storeFirstProjects(next);
              setFirst(next);
              onFirstChange();
            }}
          />
          <p className="setting__hint today-settings__order">
            How tasks are suggested: deadline or money at risk, someone waiting, priority,{first.names.length > 0 && " projects that go first,"} longest overdue.
          </p>
          <div className="setting setting--col">
            <div className="setting__row">
              <span className="setting__label">Group tasks by topic</span>
              <Segmented
                label="Group tasks by topic"
                value={topicsOn ? "on" : "off"}
                options={[
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => onTopicsChange(v === "on")}
              />
            </div>
            <span className="setting__hint">
              Claude Haiku puts small topic labels like Business or Admin over the Tasks tab. Only new or renamed
              tasks are sent. Needs the Claude key.
            </span>
          </div>
          <CalendarTarget />
        </>
      )}
    </>
  );
}

// Settings → "Connections": the Todoist key, the Claude key, Google Calendar and iCloud, each
// once. The Focus guard uses the same stored Todoist key. Status is read when this
// section opens, so nothing touches the Keychain while it stays closed.
export function ConnectionsSettings({
  onConnectionsChanged,
  atICloud,
}: Pick<Props, "onConnectionsChanged" | "atICloud">) {
  const [status, setStatus] = useState<TodayStatus | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = () => {
    void getBridge()
      .then((b) => b.status())
      .then((st) => {
        setStatus(st);
        setFailed(false);
      })
      .catch(() => {
        setStatus(null);
        setFailed(true);
      });
  };

  useEffect(refresh, []);

  const changed = (kind: "todoist" | "claude" | "google" | "icloud") => {
    refresh();
    onConnectionsChanged(kind);
  };

  if (!status) {
    return (
      <p className="setting__hint">
        {failed ? "Couldn't read the connection status." : "Checking connections…"}
      </p>
    );
  }

  return (
    <div className="today-settings">
      <KeyField
        label="Todoist API key"
        saved={status.todoist}
        placeholder="Paste your API key"
        onSave={async (v) => {
          const b = await getBridge();
          const r = await b.todoistSetToken(v);
          changed("todoist");
          return r;
        }}
        onRemove={async () => {
          const b = await getBridge();
          await b.todoistClearToken();
          changed("todoist");
        }}
        hint="With a key, your Todoist tasks show instead of Focusbox's own tasks. Those are kept and come back when you remove the key. Used by the Today view and the Focus guard. Tasks from all projects. Focusbox closes or reopens the tasks and subtasks you tick, adds steps from Today's 3 as subtasks, and the Tasks tab adds, edits and deletes tasks. In Todoist: Settings, Integrations, Developer."
        note="Focusbox is not created by, affiliated with, or supported by Todoist."
      />
      <KeyField
        label="Claude API key"
        saved={status.claude}
        placeholder="Paste your key"
        onSave={async (v) => {
          const b = await getBridge();
          const r = await b.claudeSetKey(v);
          changed("claude");
          return r;
        }}
        onRemove={async () => {
          const b = await getBridge();
          await b.claudeClearKey();
          changed("claude");
        }}
        hint={
          "Make a key in the Claude Console, under API keys. Anthropic charges you for its use. " +
          "Kept in this computer's own password store, never synced. Without a key, Focusbox sorts your tasks by deadline, priority and days overdue. " +
          'With the Today view on, Claude gets your tasks (title, project, labels, priority, dates, length), and nothing from your notes. ' +
          "When you ask something, it also gets your question, the chat and the names and times of today's remaining events."
        }
      />
      <GoogleRow status={status} onChanged={changed} />
      <ICloudSetting status={status} goThere={atICloud} onChanged={() => changed("icloud")} />
    </div>
  );
}

type Connection = "todoist" | "claude" | "google" | "icloud";

const REMOVE: Record<Connection, (b: TodayBridge) => Promise<void>> = {
  todoist: (b) => b.todoistClearToken(),
  claude: (b) => b.claudeClearKey(),
  google: (b) => b.googleDisconnect(),
  icloud: (b) => b.icloudDisconnect(),
};

/** The same, drawn: one row for each thing that is still connected, and nothing when nothing is. */
export function StillConnectedRows({
  status,
  busy,
  error,
  onRemove,
}: {
  status: TodayStatus;
  busy: Connection | null;
  error: string | null;
  onRemove: (what: Connection) => void;
}) {
  const as = (email: string | null | undefined) => (email ? `Connected as ${email}` : "Connected");
  const there = (state: string | undefined) => state === "connected" || state === "reconnect";
  const rows = [
    status.todoist && { id: "todoist" as const, label: "Todoist", text: "Key saved", button: "Remove" },
    status.claude && { id: "claude" as const, label: "Claude", text: "Key saved", button: "Remove" },
    there(status.google) && { id: "google" as const, label: "Google Calendar", text: as(status.googleEmail), button: "Disconnect" },
    there(status.icloud) && { id: "icloud" as const, label: "iCloud Calendar", text: as(status.icloudEmail), button: "Disconnect" },
  ].filter((r) => !!r);
  if (!rows.length && !error) return null;
  return (
    <div className="setting setting--col">
      <span className="setting__label">Still saved on this computer</span>
      <span className="setting__hint">Kept for when you have the plan. Until then Focusbox reads nothing from them.</span>
      <div className="today-settings still-connected">
        {rows.map((r) => (
          <div key={r.id} className="today-settings__row">
            <div className="today-settings__text">
              <span className="setting__label">{r.label}</span>
              <span className="setting__hint today-settings__account">{r.text}</span>
            </div>
            <button type="button" className="account__btn" aria-label={`${r.button} ${r.label}`} disabled={busy !== null} onClick={() => onRemove(r.id)}>
              {r.button}
            </button>
          </div>
        ))}
      </div>
      {error && (
        <span className="account__status account__status--error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Settings, Connections without the plan: what is still saved can be taken away. Without this someone
 *  whose plan ended would have no way to do that. */
export function StillConnected() {
  const [status, setStatus] = useState<TodayStatus | null>(null);
  const [busy, setBusy] = useState<Connection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = () =>
    getBridge()
      .then((b) => b.status())
      .then(setStatus, () => setError("Couldn't read what is still connected. Close Settings and try again."));
  useEffect(() => void read(), []);
  async function remove(what: Connection) {
    setBusy(what);
    setError(null);
    try {
      await REMOVE[what](await getBridge());
      await read();
    } catch (e) {
      setError(`Couldn't remove it: ${errorText(e)}.`);
    } finally {
      setBusy(null);
    }
  }
  return <StillConnectedRows status={status ?? NOTHING} busy={busy} error={error} onRemove={(what) => void remove(what)} />;
}

const NOTHING: TodayStatus = { todoist: false, claude: false, google: "disconnected", googleEmail: null };
