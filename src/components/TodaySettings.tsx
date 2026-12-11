import { useEffect, useRef, useState } from "react";
import { errorText, getBridge, GOOGLE_UNAVAILABLE, type TodayStatus } from "../lib/todayBridge";
import type { Placement, TodayModel } from "../lib/todaySettings";

interface Props {
  enabled: boolean;
  onEnabledChange: (on: boolean) => void;
  model: TodayModel;
  onModelChange: (m: TodayModel) => void;
  placement: Placement;
  onPlacementChange: (p: Placement) => void;
  /** A key or connection changed: the Today view should fetch again. */
  onConnectionsChanged: (kind: "todoist" | "claude" | "google") => void;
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
}: {
  label: string;
  saved: boolean;
  placeholder: string;
  onSave: (v: string) => Promise<string>;
  onRemove: () => Promise<void>;
  hint: string;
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
    </div>
  );
}

function GoogleRow({ status, onChanged }: { status: TodayStatus; onChanged: (kind: "google") => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const connectSeq = useRef(0);

  // Not blocked while waiting: if the sign-in tab was closed, Connect again opens a new
  // one and the old wait ends ("cancelled", ignored here).
  async function connect() {
    const my = ++connectSeq.current;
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
      : "Today's events in the day column. Read-only.";

  return (
    <div className="today-settings__row">
      <div className="today-settings__text">
        <span className="setting__label">Google Calendar</span>
        <span className="setting__hint">{hint}</span>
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
        <button type="button" className="account__btn account__btn--primary" disabled={busy} onClick={() => void connect()}>
          {waiting ? "Open Google again" : state === "reconnect" ? "Reconnect" : "Connect"}
        </button>
      )}
      {message && <span className="account__status today-settings__msg">{message}</span>}
    </div>
  );
}

// Settings → "Today view". The switch is Off by default (like the habit tracker); with it
// Off nothing below renders, so no Keychain item is read and nothing is fetched.
export default function TodaySettings({
  enabled,
  onEnabledChange,
  model,
  onModelChange,
  placement,
  onPlacementChange,
  onConnectionsChanged,
}: Props) {
  const [status, setStatus] = useState<TodayStatus | null>(null);

  const refresh = () => {
    void getBridge()
      .then((b) => b.status())
      .then(setStatus)
      .catch(() => setStatus(null));
  };

  useEffect(() => {
    if (enabled) refresh();
  }, [enabled]);

  const changed = (kind: "todoist" | "claude" | "google") => {
    refresh();
    onConnectionsChanged(kind);
  };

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
          Up next from Todoist above the timer, today's calendar on the left, and Ask Focusbox.
        </span>
      </div>
      {enabled && status && (
        <div className="today-settings">
          <span className="today-settings__group">Connections</span>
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
            hint="Tasks from all projects. Focusbox only closes a task when you tap Done, and adds subtasks only when you tap Add. In Todoist: Settings, Integrations, Developer."
          />
          <GoogleRow status={status} onChanged={changed} />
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
            hint="Stored in the macOS Keychain, never synced. Without a key, Up next uses a plain sort."
          />
          <span className="today-settings__group">AI</span>
          <div className="setting">
            <span className="setting__label">Model</span>
            <Segmented
              label="Model"
              value={model}
              options={[
                { value: "haiku", label: "Haiku · fast" },
                { value: "sonnet", label: "Sonnet · smarter" },
              ]}
              onChange={onModelChange}
            />
          </div>
          <div className="setting">
            <span className="setting__label">Re-rank Up next</span>
            <span className="today-settings__value">On open + after Done or Skip</span>
          </div>
          <div className="setting setting--col">
            <div className="setting__row">
              <span className="setting__label">Place tasks in calendar</span>
              <Segmented
                label="Place tasks in calendar"
                value={placement}
                options={[
                  { value: "off", label: "Off" },
                  { value: "suggest", label: "Suggest" },
                  { value: "auto", label: "Auto" },
                ]}
                onChange={onPlacementChange}
              />
            </div>
            <span className="setting__hint">Saved for later. This version never writes to your calendar.</span>
          </div>
          <p className="setting__hint today-settings__order">
            Ranking order: deadline or money at risk, someone waiting, makes money, priority, longest overdue.
          </p>
        </div>
      )}
    </>
  );
}
