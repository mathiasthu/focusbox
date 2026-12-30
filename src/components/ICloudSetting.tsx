import { useEffect, useRef, useState } from "react";
import { errorText, getBridge, type ICloudCalendar, type TodayStatus } from "../lib/todayBridge";
import { DEFAULT_CALENDAR, getCalendarTarget, setCalendarTarget } from "../lib/calendarEdit";
import { sourceOf } from "../lib/calendarSources";

const REFUSED: Record<string, string> = {
  auth: "Apple didn't accept that. Check the email and make a new app-specific password.",
  bad_email: "Type the email of your Apple Account.",
  cancelled: "Disconnected before it was done. Connect again.",
  not_app_password: "That isn't an app-specific password, so it wasn't sent. One looks like abcd-efgh-ijkl-mnop.",
};

/** Settings, Connections: iCloud calendars, with an app-specific password. It goes to Rust once and
 *  is never shown again. */
export default function ICloudSetting({ status, goThere, onChanged }: { status: TodayStatus; goThere: boolean; onChanged: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const connected = status.icloud === "connected";
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!goThere || !first.current) return;
    first.current.closest(".today-settings__key")?.scrollIntoView({ block: "center" });
    first.current.focus({ preventScroll: true });
  }, [goThere]);
  const ready = !busy && email.trim() !== "" && password.trim() !== "";

  async function run(job: () => Promise<string | null>, what: string) {
    setBusy(true);
    setMessage(null);
    setFailed(false);
    try {
      const refused = await job();
      setFailed(!!refused);
      setMessage(refused);
      if (!refused) onChanged();
    } catch (e) {
      setFailed(true);
      setMessage(`${what} ${errorText(e, "iCloud")}.`);
    } finally {
      setBusy(false);
    }
  }

  const signedOut = status.icloud === "reconnect";
  /** `again`: with the password that is still saved, in case the fault was on Apple's side. */
  const connect = (again = false) =>
    run(async () => {
      const r = await (await getBridge()).icloudConnect(again ? "" : email, again ? "" : password);
      if (r !== "ok") return REFUSED[r] ?? "That didn't work. Try again.";
      setPassword("");
      return null;
    }, "Couldn't connect.");

  const disconnect = () =>
    run(async () => {
      await (await getBridge()).icloudDisconnect();
      return null;
    }, "Couldn't disconnect.");

  if (connected) {
    return (
      <div className="today-settings__key">
        <div className="today-settings__row">
          <div className="today-settings__text">
            <span className="setting__label">iCloud Calendar</span>
            <span className="setting__hint">Today's events in the day column. Click one for details, drag it to move it, or drag on empty time to add one.</span>
          </div>
          <div className="today-settings__actions">
            <span className="today-settings__ok today-settings__account">{status.icloudEmail ? `Connected as ${status.icloudEmail}` : "Connected"}</span>
            <button type="button" className="account__btn" disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </div>
        </div>
        {message && <span className="account__status account__status--error" role="alert">{message}</span>}
        <ShownCalendars key={status.icloudEmail} onChanged={onChanged} />
      </div>
    );
  }

  const submitOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && ready) void connect();
  };
  return (
    <div className="today-settings__key">
      <span className="setting__label">iCloud Calendar</span>
      {signedOut && (
        <div className="today-settings__actions">
          <span className="account__status account__status--error">iCloud signed Focusbox out. Try again, or connect with a new app-specific password.</span>
          <button type="button" className="account__btn" disabled={busy} onClick={() => void connect(true)}>
            Try again
          </button>
          <button type="button" className="account__btn" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </button>
        </div>
      )}
      <div className="account__row icloud-setting__fields">
        <input ref={first} className="account__input" type="email" autoComplete="off" spellCheck={false} placeholder="Apple Account email"
          aria-label="Apple Account email" value={email} disabled={busy} onChange={(e) => setEmail(e.target.value)} onKeyDown={submitOnEnter} />
        <input className="account__input" type="password" autoComplete="off" spellCheck={false} placeholder="App-specific password"
          aria-label="App-specific password" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} onKeyDown={submitOnEnter} />
        <button type="button" className="account__btn account__btn--primary" disabled={!ready} onClick={() => void connect()}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
      {message && <span className={`account__status${failed ? " account__status--error" : ""}`} role="alert">{message}</span>}
      <span className="setting__hint">
        Not your normal Apple password. Make one at account.apple.com: Sign-In and Security, App-Specific Passwords. It is kept in this
        computer's own password store and only sent to Apple. You can take it back there at any time.
      </span>
    </div>
  );
}

/** New events can't go into an iCloud calendar that is hidden or of another account: back to the main one. */
function forgetTarget(list: ICloudCalendar[]) {
  const target = getCalendarTarget();
  if (sourceOf({ calendarId: target }) === "icloud" && !list.some((c) => c.id === target && c.shown)) setCalendarTarget(DEFAULT_CALENDAR);
}

/** Which iCloud calendars show on the day. */
function ShownCalendars({ onChanged }: { onChanged: () => void }) {
  const [calendars, setCalendars] = useState<ICloudCalendar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void getBridge()
      .then((b) => b.icloudCalendars())
      .then((list) => {
        if (!alive.current) return;
        setCalendars(list);
        forgetTarget(list);
      })
      .catch((e) => alive.current && setError(errorText(e, "iCloud")));
    return () => {
      alive.current = false;
    };
  }, []);

  async function show(id: string, shown: boolean) {
    setSaving(true);
    setError(null);
    try {
      await (await getBridge()).icloudShowCalendar(id, shown);
      const list = (calendars ?? []).map((c) => (c.id === id ? { ...c, shown } : c));
      setCalendars(list);
      forgetTarget(list);
      onChanged();
    } catch (e) {
      setError(errorText(e, "iCloud"));
      if (String(e) === "reconnect") onChanged(); // Apple refused the password meanwhile
    } finally {
      setSaving(false);
    }
  }

  if (!calendars && !error) return <span className="setting__hint">Loading your calendars…</span>;
  return (
    <div className="icloud-setting__list" role="group" aria-label="iCloud calendars to show">
      {(calendars ?? []).map((c) => (
        <label key={c.id} className="account__checkbox">
          <input type="checkbox" checked={c.shown} disabled={saving} onChange={(e) => void show(c.id, e.target.checked)} />
          <span>{c.name}</span>
        </label>
      ))}
      {error && <span className="account__status account__status--error" role="alert">{error}.</span>}
    </div>
  );
}
