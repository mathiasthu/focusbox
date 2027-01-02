// Settings → "Focus guard" (macOS desktop only; Settings renders this only when the Rust
// side reports the guard as supported). Device-local: stored in localStorage via
// focusGuard.ts, never in the settings sync blob.
import { useEffect, useState } from "react";
import { AutomationPermissions } from "./AutomationPermissions";
import {
  addAlwaysApp,
  addAlwaysDomain,
  addedAllow,
  addGuardProject,
  appDisplayName,
  defaultAllow,
  formatClock,
  guardRunningApps,
  PAUSE_OPTIONS,
  plainWords,
  projectsIn,
  removeAdded,
  removeAlwaysApp,
  removeAlwaysDomain,
  trimGuardProject,
  type AllowedApp,
  type AllowOverrides,
  type AlwaysAllow,
  GRACE_OPTIONS,
  IDLE_OPTIONS,
  previewNudge,
  todoistHint,
  todoistStatus,
  type GuardLists,
  type GuardPrefs,
  type GuardProject,
  type TodoistStatus,
} from "../lib/focusGuard";
import Dropdown, { timeOptions } from "./Dropdown";
import { WEEKDAYS } from "../lib/startNudge";

interface Props {
  prefs: GuardPrefs;
  onChange: (next: GuardPrefs) => void;
  onOpenStats: () => void;
  /** The current Focus card's text, for "Preview nudge" ("" when there is none). */
  previewTask: string;
  extras: GuardExtras;
  /** Switches Settings to the Connections section, where the Todoist key lives, or the plan without it. */
  onOpenConnections: () => void;
}

/** The always-allowed list, the projects, the per-task overrides and "Pause guard", owned by App.tsx. */
export interface GuardExtras {
  /** The paid parts are open. The start nudge is one of them: it asks about Todoist's suggestions. */
  paidOpen: boolean;
  alwaysAllow: AlwaysAllow;
  onAlwaysAllowChange: (next: AlwaysAllow) => void;
  lists: GuardLists;
  onOverridesChange: (next: AllowOverrides) => void;
  onProjectsChange: (next: GuardProject[]) => void;
  /** Epoch ms; 0 = not paused. */
  pausedUntil: number;
  onPause: (minutes: number) => void;
  onResume: () => void;
  /** "Stop for today" is in force for the start nudge (Settings shows "Stopped for today."). */
  startStopped: boolean;
  /** "Resume": clears the stop for today. */
  onStartResume: () => void;
}

export function Chip({ label, onRemove, muted, title }: { label: string; onRemove?: () => void; muted?: boolean; title?: string }) {
  return (
    <span className={`guard-chip${muted ? " guard-chip--muted" : ""}`} title={title}>
      {label}
      {onRemove && (
        <button type="button" className="guard-chip__x" aria-label={`Remove ${label}`} onClick={onRemove}>
          ×
        </button>
      )}
    </span>
  );
}

/** "Always allowed": on task for every task. Sites typed in, apps picked from what's running. */
function AlwaysAllowed({ extras }: { extras: GuardExtras }) {
  const { alwaysAllow: a, onAlwaysAllowChange: set } = extras;
  const [site, setSite] = useState("");
  const [siteError, setSiteError] = useState<string | null>(null);
  const [running, setRunning] = useState<AllowedApp[] | null>(null);
  const [pick, setPick] = useState("");

  function addSite() {
    const r = addAlwaysDomain(a, site);
    if (r.error) {
      setSiteError(r.error);
      return;
    }
    setSiteError(null);
    setSite("");
    set(r.next);
  }

  async function openPicker() {
    const apps = (await guardRunningApps()).filter((x) => !a.apps.some((y) => y.bundleId === x.bundleId));
    setRunning(apps);
    setPick(apps[0]?.bundleId ?? "");
  }

  return (
    <div className="guard-settings__allow">
      <span className="guard-settings__label">Always allowed</span>
      <span className="setting__hint">
        Counts for every task. For apps that only fit some tasks, use Allow on the nudge instead.
      </span>
      <div className="guard-chips">
        {a.apps.map((x) => (
          <Chip key={x.bundleId} label={x.name} title={x.bundleId} onRemove={() => set(removeAlwaysApp(a, x.bundleId))} />
        ))}
        {a.domains.map((d) => (
          <Chip key={d} label={d} onRemove={() => set(removeAlwaysDomain(a, d))} />
        ))}
        {a.apps.length === 0 && a.domains.length === 0 && <span className="setting__hint">Nothing yet.</span>}
      </div>
      <div className="account__row guard-settings__keyrow">
        <input
          className="account__input"
          type="text"
          spellCheck={false}
          placeholder="Add site, e.g. github.com"
          value={site}
          onChange={(e) => {
            setSite(e.target.value);
            setSiteError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && site.trim()) addSite();
          }}
          aria-label="Add site"
        />
        <button type="button" className="account__btn" disabled={!site.trim()} onClick={addSite}>
          Add site
        </button>
      </div>
      {siteError && <span className="account__status account__status--error">{siteError}</span>}
      {running === null ? (
        <button type="button" className="account__btn" onClick={() => void openPicker()}>
          Add app
        </button>
      ) : running.length === 0 ? (
        <span className="setting__hint">No other running apps to add.</span>
      ) : (
        <div className="account__row guard-settings__keyrow">
          <Dropdown
            ariaLabel="Running apps"
            value={pick}
            options={running.map((x) => ({ value: x.bundleId, label: x.name }))}
            onChange={setPick}
          />
          <button
            type="button"
            className="account__btn account__btn--primary"
            disabled={!pick}
            onClick={() => {
              const app = running.find((x) => x.bundleId === pick);
              if (app) set(addAlwaysApp(a, app));
              setRunning(null);
            }}
          >
            Add
          </button>
          <button type="button" className="account__btn" onClick={() => setRunning(null)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** One project: the words that name it, its sites and apps, and what its extra words bring. */
function ProjectChips({ p, list, set }: { p: GuardProject; list: GuardProject[]; set: (next: GuardProject[]) => void }) {
  const trim = (what: Parameters<typeof trimGuardProject>[2]) => set(trimGuardProject(list, p.name, what));
  const extra = p.hints || p.replies;
  // A project that goes by its own name only needs no chip to say so.
  const words = p.words.length === 1 && p.words[0] === plainWords(p.name) ? [] : p.words;
  return (
    <>
      <div className="guard-chips">
        {words.map((w) => (
          // The last word stays: without one no task would name the project.
          <Chip key={`w-${w}`} label={`"${w}"`} title="A word in the task name" onRemove={p.words.length > 1 ? () => trim({ word: w }) : undefined} />
        ))}
        {p.apps.map((b) => (
          <Chip key={`a-${b}`} label={appDisplayName(b)} title={b} onRemove={() => trim({ app: b })} />
        ))}
        {p.domains.map((d) => (
          <Chip key={`d-${d}`} label={d} onRemove={() => trim({ domain: d })} />
        ))}
        {p.hints?.words.map((w) => (
          <Chip key={`h-${w}`} label={`"${w}"`} muted title={`Allows ${p.hints!.domains.join(", ")}`} onRemove={() => trim({ word: w })} />
        ))}
        {p.replies && <Chip label="replies to customers" muted title={`Allows ${p.replies.join(", ")}`} onRemove={() => trim({ replies: true })} />}
      </div>
      {extra && <span className="setting__hint">Faded words only allow its sites, nothing more.</span>}
    </>
  );
}

/** "Your projects": tasks that name one share its sites and everything that is allowed on a nudge. */
function YourProjects({ extras }: { extras: GuardExtras }) {
  const list = extras.lists.projects;
  const set = extras.onProjectsChange;
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add() {
    const r = addGuardProject(list, name, site);
    setError(r.error ?? null);
    if (r.error) return;
    setName("");
    setSite("");
    set(r.next);
  }
  const field = (label: string, value: string, change: (v: string) => void) => (
    <input
      className="account__input"
      type="text"
      spellCheck={false}
      autoComplete="off"
      maxLength={60}
      placeholder={label}
      value={value}
      onChange={(e) => {
        change(e.target.value);
        setError(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && name.trim()) add();
      }}
      aria-label={label}
    />
  );

  return (
    <div className="guard-settings__allow">
      <span className="guard-settings__label">Your projects</span>
      <span className="setting__hint">
        When a task has the project's name in it, the project's sites are allowed. So is anything you said yes to in another task of that project.
      </span>
      {list.map((p) => (
        <div key={p.name} className="guard-project">
          <div className="setting__row">
            <span className="setting__label">{p.name}</span>
            <button type="button" className="account__link" aria-label={`Remove ${p.name}`} onClick={() => set(list.filter((x) => x !== p))}>
              Remove
            </button>
          </div>
          <ProjectChips p={p} list={list} set={set} />
        </div>
      ))}
      {list.length === 0 && <span className="setting__hint">Nothing yet.</span>}
      <div className="account__row guard-settings__keyrow">
        {field("Project name", name, setName)}
        {field("Site, if it has one", site, setSite)}
        <button type="button" className="account__btn" disabled={!name.trim()} onClick={add}>
          Add project
        </button>
      </div>
      {error && <span className="account__status account__status--error">{error}</span>}
    </div>
  );
}

/** What counts as on task for the current Focus task: name-derived (fixed) and added. */
function TaskAllowed({ task, extras }: { task: string; extras: GuardExtras }) {
  const { overrides, projects } = extras.lists;
  const fromName = defaultAllow(task, projects);
  const all = addedAllow(task, overrides, projects);
  // What the name already allows is shown once, as the faded one: removing it does nothing.
  const added = {
    apps: all.apps.filter((b) => !fromName.apps.includes(b)),
    domains: all.domains.filter((d) => !fromName.domains.includes(d)),
  };
  const project = projectsIn(task, projects).join(" and ");
  const known = extras.alwaysAllow.apps;
  const nothing = !fromName.apps.length && !fromName.domains.length && !added.apps.length && !added.domains.length;
  const remove = (r: { app?: string; domain?: string }) => extras.onOverridesChange(removeAdded(overrides, task, r, projects));
  return (
    <div className="guard-settings__allow">
      <span className="guard-settings__label">Allowed for "{task}"</span>
      <div className="guard-chips">
        {fromName.apps.map((b) => (
          <Chip key={`n-${b}`} label={appDisplayName(b, known)} muted title="From task name" />
        ))}
        {fromName.domains.map((d) => (
          <Chip key={`n-${d}`} label={d} muted title="From task name" />
        ))}
        {added.apps.map((b) => (
          <Chip key={`a-${b}`} label={appDisplayName(b, known)} title={b} onRemove={() => remove({ app: b })} />
        ))}
        {added.domains.map((d) => (
          <Chip key={`a-${d}`} label={d} onRemove={() => remove({ domain: d })} />
        ))}
        {nothing && <span className="setting__hint">Only the always-allowed list. Use "Allow" on a reminder to add more.</span>}
      </div>
      {(fromName.apps.length > 0 || fromName.domains.length > 0) && (
        <span className="setting__hint">Faded ones come from the task name.</span>
      )}
      {project && added.apps.length + added.domains.length > 0 && (
        <span className="setting__hint">The others count for all your {project} tasks.</span>
      )}
    </div>
  );
}

function PauseRow({ extras }: { extras: GuardExtras }) {
  // Re-render each minute isn't needed: App clears pausedUntil when it runs out.
  if (extras.pausedUntil > Date.now()) {
    return (
      <div className="setting__row">
        <span className="guard-settings__label">Paused until {formatClock(extras.pausedUntil)}</span>
        <button type="button" className="account__btn account__btn--primary" onClick={extras.onResume}>
          Resume now
        </button>
      </div>
    );
  }
  return (
    <div className="setting__row">
      <span className="guard-settings__label">Pause guard</span>
      <div className="segmented" role="group" aria-label="Pause guard">
        {PAUSE_OPTIONS.map((m) => (
          <button key={m} type="button" className="segmented__opt" onClick={() => extras.onPause(m)}>
            {m} min
          </button>
        ))}
      </div>
    </div>
  );
}

function OnOff({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      <button
        type="button"
        className={`segmented__opt${value ? " segmented__opt--active" : ""}`}
        aria-pressed={value}
        onClick={() => onChange(true)}
      >
        On
      </button>
      <button
        type="button"
        className={`segmented__opt${!value ? " segmented__opt--active" : ""}`}
        aria-pressed={!value}
        onClick={() => onChange(false)}
      >
        Off
      </button>
    </div>
  );
}

/** The guard uses the Todoist key saved under Connections. No second field here: if something waits
 * for Todoist or the key was refused, say so in one line and point there. */
function TodoistKeyHint({ paidOpen, onOpenConnections }: { paidOpen: boolean; onOpenConnections: () => void }) {
  const [status, setStatus] = useState<TodoistStatus | null>(null);
  useEffect(() => {
    void todoistStatus().then(setStatus);
  }, []);

  const hint = status && todoistHint(status, paidOpen);
  if (!hint) return null;
  return (
    <span className="setting__hint">
      {hint.text}
      {hint.fix && (
        <>
          {" "}
          <button type="button" className="account__link" onClick={onOpenConnections}>
            Fix it in Connections
          </button>
        </>
      )}
    </span>
  );
}

/** "Preview nudge". Shown whether or not the guard is on, so it can be seen first. */
function NudgeLook({ previewTask }: Pick<Props, "previewTask">) {
  const [note, setNote] = useState<string | null>(null);

  async function preview() {
    setNote(null);
    try {
      const r = await previewNudge(previewTask, true);
      if (r === "real_nudge_open") setNote("A real reminder is open right now.");
    } catch (err) {
      setNote(`Couldn't open the preview: ${String(err)}`);
    }
  }

  return (
    <>
      <div className="setting__row">
        <span className="setting__hint">See how the reminder looks.</span>
        <button type="button" className="account__btn" onClick={() => void preview()}>
          Preview nudge
        </button>
      </div>
      {note && <span className="account__status">{note}</span>}
    </>
  );
}

export default function FocusGuardSettings({ prefs, onChange, onOpenStats, previewTask, extras, onOpenConnections }: Props) {
  const set = (patch: Partial<GuardPrefs>) => onChange({ ...prefs, ...patch });
  const sn = prefs.startNudge;
  const setStart = (patch: Partial<GuardPrefs["startNudge"]>) => set({ startNudge: { ...sn, ...patch } });

  return (
    <div className="setting setting--col guard-settings">
      <div className="setting__row">
        <span className="setting__label">Focus guard</span>
        <OnOff label="Focus guard" value={prefs.enabled} onChange={(v) => set({ enabled: v })} />
      </div>
      <span className="setting__hint">
        While a Focus task's timer runs, a full-screen reminder appears if you stay in an app or site
        that isn't part of the task. Pause the timer and it leaves you alone. Applies to this Mac only.
      </span>

      <AutomationPermissions />

      {prefs.enabled && (
        <>
          <PauseRow extras={extras} />

          <div className="setting__row">
            <span className="guard-settings__label">Grace period</span>
            <div className="segmented" role="group" aria-label="Grace period">
              {GRACE_OPTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`segmented__opt${prefs.graceSecs === s ? " segmented__opt--active" : ""}`}
                  aria-pressed={prefs.graceSecs === s}
                  onClick={() => set({ graceSecs: s })}
                >
                  {s < 60 ? `${s}s` : `${s / 60}m`}
                </button>
              ))}
            </div>
          </div>

          <div className="setting__row">
            <span className="guard-settings__label">Idle after</span>
            <div className="segmented" role="group" aria-label="Idle after">
              {IDLE_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`segmented__opt${prefs.idleMins === m ? " segmented__opt--active" : ""}`}
                  aria-pressed={prefs.idleMins === m}
                  onClick={() => set({ idleMins: m })}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>
          <span className="setting__hint">
            No input for this long pauses the guard. Videos in the app in front still count.
          </span>

          <div className="setting__row">
            <span className="guard-settings__label">Block new tasks completely</span>
            <OnOff
              label="Block new tasks completely"
              value={prefs.blockCompletely}
              onChange={(v) => set({ blockCompletely: v })}
            />
          </div>

          <div className="setting__row">
            <span className="guard-settings__label">Start nudge</span>
            {extras.paidOpen ? (
              <OnOff label="Start nudge" value={sn.enabled} onChange={(v) => setStart({ enabled: v })} />
            ) : (
              <button type="button" className="account__btn" onClick={onOpenConnections}>
                See the plan
              </button>
            )}
          </div>
          <span className="setting__hint">
            During work hours, asks you to start today's next task when no timer has run for 10 minutes.{" "}
            {extras.paidOpen ? "Needs the Today view." : "This is part of the plan, because it asks about your tasks in Todoist."}
          </span>
          {extras.paidOpen && sn.enabled && (
            <>
              <div className="setting__row">
                <span className="guard-settings__label">Work hours</span>
                <div className="account__row guard-settings__keyrow">
                  <Dropdown
                    ariaLabel="Work hours start"
                    value={sn.start}
                    options={timeOptions(sn.start)}
                    onChange={(start) => setStart({ start })}
                  />
                  <Dropdown
                    ariaLabel="Work hours end"
                    value={sn.end}
                    options={timeOptions(sn.end)}
                    onChange={(end) => setStart({ end })}
                  />
                </div>
              </div>
              <span className="guard-settings__label">Days</span>
              <div className="segmented guard-settings__days" role="group" aria-label="Days">
                {WEEKDAYS.map((d) => {
                  const on = sn.days.includes(d.iso);
                  return (
                    <button
                      key={d.iso}
                      type="button"
                      className={`segmented__opt${on ? " segmented__opt--active" : ""}`}
                      aria-pressed={on}
                      onClick={() =>
                        setStart({
                          days: (on ? sn.days.filter((x) => x !== d.iso) : [...sn.days, d.iso]).sort((a, b) => a - b),
                        })
                      }
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
              {extras.startStopped && (
                <div className="setting__row">
                  <span className="guard-settings__label">Stopped for today.</span>
                  <button type="button" className="account__btn" onClick={extras.onStartResume}>
                    Resume
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      <AlwaysAllowed extras={extras} />
      <YourProjects extras={extras} />
      {previewTask.trim() && <TaskAllowed task={previewTask} extras={extras} />}

      <NudgeLook previewTask={previewTask} />

      <TodoistKeyHint paidOpen={extras.paidOpen} onOpenConnections={onOpenConnections} />

      <button type="button" className="account__btn" onClick={onOpenStats}>
        Stats
      </button>
    </div>
  );
}
