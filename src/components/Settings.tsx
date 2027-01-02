import { useEffect, useState, type CSSProperties } from "react";
import { useMedia } from "../hooks/useMedia";
import type { ThemeMode } from "../lib/theme";
import { ACCENTS, type AccentId } from "../lib/accent";
import type { Circle } from "../lib/design";
import { SUPPORT_URL, SUPPORT_EMAIL, APP_VERSION } from "../lib/config";
import { isTrayAvailable } from "../lib/tray";
import { isAutostartAvailable } from "../lib/autostart";
import { playChime, SOUNDS, type SoundId } from "../lib/chime";
import { stepZoom, ZOOM_DEFAULT, ZOOM_STEPS, zoomLabel } from "../lib/zoom";

const zoomKeys = /\bMac/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "")
  ? "use ⌘+, ⌘− and ⌘0"
  : "use Ctrl +, Ctrl − and Ctrl 0";
import AccountSync from "./AccountSync";
import FocusGuardSettings from "./FocusGuardSettings";
import DesignSetting from "./DesignSetting";
import NotesAside from "./NotesAside";
import TodaySettings, { ConnectionsSettings, StillConnected } from "./TodaySettings";
import PlanOffer from "./PlanOffer";
import { PLAN_FREE } from "../lib/planTexts";
import type { PlanState } from "../lib/plan";
import {
  resolveSection,
  SETTINGS_SECTIONS,
  visibleSections,
  type SettingsSectionId,
} from "../lib/settingsSections";
import type { ComponentProps } from "react";
import type { GuardPrefs } from "../lib/focusGuard";
import type { GuardExtras } from "./FocusGuardSettings";
import type { SyncController } from "../hooks/useSync";

// Opens the "Support" page. The address is a fixed constant, so there is nothing to check.
async function openSupport() {
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(SUPPORT_URL);
  } else {
    window.location.assign(SUPPORT_URL);
  }
}

// Opens the support email in the user's mail client (Tauri opener on desktop — the
// capability allows mailto: — or a normal mailto navigation in the browser). The URL is
// a fixed constant, so there's no user input to guard against here.
async function openMail() {
  const url = `mailto:${SUPPORT_EMAIL}`;
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.location.href = url;
  }
}

const CIRCLES: { value: Circle; label: string }[] = [
  { value: "shrink", label: "Shrinking dot" },
  { value: "ring", label: "Open ring" },
];
const MODES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

interface Props {
  open: boolean;
  mobileWeb?: boolean;
  /** Section to show each time the dialog opens (default General). */
  initialSection?: SettingsSectionId;
  onClose: () => void;
  /** Desktop only: look for an update now; resolves to the version ready to install, or null. */
  onCheckUpdates?: () => Promise<string | null>;
  /** Install the downloaded update and restart. */
  onInstallUpdate: () => void;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  themeUnsaved?: boolean;
  accent: AccentId;
  onAccentChange: (id: AccentId) => void;
  /** Interface zoom (desktop app only); null hides the row. */
  zoom: number | null;
  onZoomChange: (z: number) => void;
  showTasks: boolean;
  /** The tasks come from Todoist: the local Tasks list is hidden whatever this switch says. */
  todoistShown: boolean;
  onShowTasksChange: (visible: boolean) => void;
  /** "Habit tracker" column (device-local, not synced; hidden in the demo). */
  habitsEnabled: boolean;
  onHabitsEnabledChange: (on: boolean) => void;
  menubarTimer: boolean;
  onMenubarTimerChange: (visible: boolean) => void;
  chime: boolean;
  onChimeChange: (enabled: boolean) => void;
  chimeSound: SoundId;
  onChimeSoundChange: (id: SoundId) => void;
  /** "Remind me to start the timer" (device-local). */
  remindStart: boolean;
  onRemindStartChange: (on: boolean) => void;
  autostart: boolean;
  onAutostartChange: (enabled: boolean) => void;
  /** macOS desktop only (the Rust side reports whether it can watch other apps). */
  guardAvailable: boolean;
  guardPrefs: GuardPrefs;
  onGuardPrefsChange: (next: GuardPrefs) => void;
  onOpenGuardStats: () => void;
  guardPreviewTask: string;
  guardExtras: GuardExtras;
  sync: SyncController;
  /** Put notes back that were set aside on the recovery screen. */
  onRestoreAside: (at: number) => Promise<void>;
  demo: boolean;
  plan: PlanState;
  /** The paid parts are open. Without them Today and Connections stay in the list and show the plan. */
  paidOpen: boolean;
  /** "Today view" section (desktop only; null hides it, e.g. in the web app). */
  today: ComponentProps<typeof TodaySettings> | null;
  /** The classic look is showing: some switches only mean something there. */
  classic: boolean;
  /** How the button of the new look runs down (device-local). */
  circle: Circle;
  onCircleChange: (c: Circle) => void;
  /** The classic or the new Focusbox; null hides the row (demo, phone). */
  design: ComponentProps<typeof DesignSetting> | null;
}

// "Check for updates" next to the version number. Found = already downloaded, so the
// second button installs it and restarts, the same as the popup's "Update and restart".
function UpdateCheck({ onCheck, onInstall }: { onCheck: () => Promise<string | null>; onInstall: () => void }) {
  const [state, setState] = useState<{ kind: "idle" | "checking" | "latest" } | { kind: "found"; version: string }>({
    kind: "idle",
  });
  const [installing, setInstalling] = useState(false);
  const check = async () => {
    setState({ kind: "checking" });
    const version = await onCheck();
    setState(version ? { kind: "found", version } : { kind: "latest" });
  };
  if (state.kind === "found") {
    return (
      <>
        {" · "}v{state.version} is available{" "}
        <button
          type="button"
          className="modal__foot-btn modal__foot-btn--strong"
          disabled={installing}
          onClick={() => {
            setInstalling(true);
            onInstall();
          }}
        >
          {installing ? "Updating…" : "Update and restart"}
        </button>
      </>
    );
  }
  return (
    <>
      {" · "}
      {state.kind === "latest" ? (
        "You have the latest version"
      ) : (
        <button type="button" className="modal__foot-btn" disabled={state.kind === "checking"} onClick={check}>
          {state.kind === "checking" ? "Checking…" : "Check for updates"}
        </button>
      )}
    </>
  );
}

function SettingsDialog({
  open,
  mobileWeb = false,
  initialSection,
  onClose,
  onCheckUpdates,
  onInstallUpdate,
  themeMode,
  onThemeChange,
  themeUnsaved,
  accent,
  onAccentChange,
  zoom,
  onZoomChange,
  showTasks,
  todoistShown,
  onShowTasksChange,
  habitsEnabled,
  onHabitsEnabledChange,
  menubarTimer,
  onMenubarTimerChange,
  chime,
  onChimeChange,
  chimeSound,
  onChimeSoundChange,
  remindStart,
  onRemindStartChange,
  autostart,
  onAutostartChange,
  guardAvailable,
  guardPrefs,
  onGuardPrefsChange,
  onOpenGuardStats,
  guardPreviewTask,
  guardExtras,
  sync,
  onRestoreAside,
  demo,
  plan,
  paidOpen,
  today,
  classic,
  circle,
  onCircleChange,
  design,
}: Props) {
  const horizontalTabs = useMedia("(max-width: 600px)");
  const [section, setSection] = useState<SettingsSectionId | undefined>(initialSection);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const visible = visibleSections({ todayAvailable: !!today, guardAvailable, demo, mobileWeb });
  const current = resolveSection(section, visible);
  const offer = <PlanOffer plan={plan} sync={sync} onAccount={() => setSection("account")} />;
  const labelOf = (id: SettingsSectionId) => SETTINGS_SECTIONS.find((x) => x.id === id)?.label ?? id;

  // Arrow keys move between sections (the list is also reachable with Tab).
  const onNavKey = (e: React.KeyboardEvent) => {
    const keys = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
    const next = visible[(visible.indexOf(current) + step + visible.length) % visible.length];
    setSection(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--settings"
        role="dialog"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal__head">
          <h2 className="modal__title">Settings</h2>
          <button className="modal__close" aria-label="Close settings" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="settings__layout">
          <nav className="settings__nav" aria-label="Settings sections" onKeyDown={onNavKey}>
            <div role="tablist" aria-orientation={horizontalTabs ? "horizontal" : "vertical"} className="settings__tabs">
              {visible.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`settings-tab-${id}`}
                  aria-selected={current === id}
                  aria-controls="settings-pane"
                  tabIndex={current === id ? 0 : -1}
                  className={`settings__tab${current === id ? " settings__tab--active" : ""}`}
                  onClick={() => setSection(id)}
                >
                  {labelOf(id)}
                </button>
              ))}
            </div>
          </nav>

          <div
            className="settings__pane"
            role="tabpanel"
            id="settings-pane"
            aria-labelledby={`settings-tab-${current}`}
          >
            <h3 className="settings__title">{labelOf(current)}</h3>

            {current === "general" && (
              <>
            {!demo && <NotesAside onRestore={onRestoreAside} />}
            {design && <DesignSetting {...design} />}
            <div className="setting">
              <span className="setting__label">Appearance</span>
              <div className="segmented" role="group" aria-label="Theme">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    className={`segmented__opt${themeMode === m.value ? " segmented__opt--active" : ""}`}
                    aria-pressed={themeMode === m.value}
                    onClick={() => onThemeChange(m.value)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {themeUnsaved && <p role="alert" className="setting__hint">
              This phone couldn’t save your appearance. It’ll last until you reload. Tap the mode again to retry.
            </p>}

            <div className="setting">
              <span className="setting__label">Accent</span>
              <div className="swatches" role="group" aria-label="Accent color">
                {ACCENTS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className={`swatch${accent === a.id ? " swatch--active" : ""}`}
                    style={{ "--swatch": a.swatch } as CSSProperties}
                    aria-label={a.label}
                    aria-pressed={accent === a.id}
                    title={a.label}
                    onClick={() => onAccentChange(a.id)}
                  />
                ))}
              </div>
            </div>

            {!classic && (
              <div className="setting setting--col">
                <div className="setting__row">
                  <span className="setting__label">Countdown</span>
                  <div className="segmented" role="group" aria-label="Countdown">
                    {CIRCLES.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        className={`segmented__opt${circle === c.value ? " segmented__opt--active" : ""}`}
                        aria-pressed={circle === c.value}
                        onClick={() => onCircleChange(c.value)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
                <span className="setting__hint">
                  {circle === "shrink"
                    ? "The dot gets smaller as the time runs out."
                    : "The dot opens up into a ring that runs out with the time."}
                </span>
              </div>
            )}

            {/* Device-local (localStorage), not synced: a zoom that suits one screen doesn't suit another. */}
            {zoom !== null && (
              <div className="setting setting--col">
                <div className="setting__row">
                  <span className="setting__label">Zoom</span>
                  {/* Same pill as Appearance and the On/Off rows: step out, the level (click
                      for 100%), step in. */}
                  <div className="segmented zoom-stepper" role="group" aria-label="Zoom">
                    <button
                      type="button"
                      className="segmented__opt zoom-stepper__step"
                      aria-label="Zoom out"
                      disabled={zoom <= ZOOM_STEPS[0]}
                      onClick={() => onZoomChange(stepZoom(zoom, -1))}
                    >
                      −
                    </button>
                    <button
                      type="button"
                      className="segmented__opt zoom-stepper__level"
                      title="Back to 100%"
                      aria-label={`Zoom ${zoomLabel(zoom)}, back to 100%`}
                      onClick={() => onZoomChange(ZOOM_DEFAULT)}
                    >
                      {zoomLabel(zoom)}
                    </button>
                    <button
                      type="button"
                      className="segmented__opt zoom-stepper__step"
                      aria-label="Zoom in"
                      disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                      onClick={() => onZoomChange(stepZoom(zoom, 1))}
                    >
                      +
                    </button>
                  </div>
                </div>
                <span className="setting__hint">
                  Makes everything bigger or smaller. You can also {zoomKeys} to zoom in, out or back to 100%.
                </span>
              </div>
            )}

            {/* Device-local (localStorage), not synced. The column needs a window at least 1100px wide. */}
            {!demo && (
              <div className="setting">
                <span className="setting__label">Habit tracker</span>
                <div className="segmented" role="group" aria-label="Habit tracker">
                  <button
                    type="button"
                    className={`segmented__opt${habitsEnabled ? " segmented__opt--active" : ""}`}
                    aria-pressed={habitsEnabled}
                    onClick={() => onHabitsEnabledChange(true)}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    className={`segmented__opt${!habitsEnabled ? " segmented__opt--active" : ""}`}
                    aria-pressed={!habitsEnabled}
                    onClick={() => onHabitsEnabledChange(false)}
                  >
                    Off
                  </button>
                </div>
              </div>
            )}

            {!mobileWeb && (
              <div className={`setting${todoistShown ? " setting--col" : ""}`}>
                <div className="setting__row">
                  <span className="setting__label">Tasks</span>
                  <div className="segmented" role="group" aria-label="Tasks">
                    <button
                      type="button"
                      className={`segmented__opt${showTasks ? " segmented__opt--active" : ""}`}
                      aria-pressed={showTasks}
                      onClick={() => onShowTasksChange(true)}
                    >
                      On
                    </button>
                    <button
                      type="button"
                      className={`segmented__opt${!showTasks ? " segmented__opt--active" : ""}`}
                      aria-pressed={!showTasks}
                      onClick={() => onShowTasksChange(false)}
                    >
                      Off
                    </button>
                  </div>
                </div>
                {todoistShown && <span className="setting__hint">Focusbox's own task list. With the Today view on, your Todoist tasks show instead.</span>}
              </div>
            )}

            {/* Desktop only. Unlike most rows here, this one isn't synced — it registers
                a login item on THIS machine (see autostart.ts), hence the hint. */}
            {isAutostartAvailable && (
              <div className="setting setting--col">
                <div className="setting__row">
                  <span className="setting__label">Start on login</span>
                  <div className="segmented" role="group" aria-label="Start on login">
                    <button
                      type="button"
                      className={`segmented__opt${autostart ? " segmented__opt--active" : ""}`}
                      aria-pressed={autostart}
                      onClick={() => onAutostartChange(true)}
                    >
                      On
                    </button>
                    <button
                      type="button"
                      className={`segmented__opt${!autostart ? " segmented__opt--active" : ""}`}
                      aria-pressed={!autostart}
                      onClick={() => onAutostartChange(false)}
                    >
                      Off
                    </button>
                  </div>
                </div>
                <span className="setting__hint">
                  Opens Focusbox when you sign in to this computer. Applies to this device only.
                </span>
              </div>
            )}

            {!demo && (
              <div className="setting setting--col">
                <span className="setting__label">Help &amp; feedback</span>
                <button type="button" className="account__link" onClick={() => void openMail()}>
                  {SUPPORT_EMAIL}
                </button>
                <span className="setting__hint">
                  Spotted a bug or need a hand? Email me and I'll get back to you.
                </span>
              </div>
            )}

            {!demo && (
              <div className="setting setting--col">
                <span className="setting__label">Enjoying Focusbox?</span>
                <button className="support" onClick={() => void openSupport()}>
                  <span className="support__heart">♥</span> Support Focusbox
                </button>
                <span className="setting__hint">
                  {PLAN_FREE} The code is public. Support is optional and always appreciated.
                </span>
              </div>
            )}
              </>
            )}

            {current === "today" && today && !demo && (paidOpen ? <TodaySettings {...today} /> : offer)}

            {current === "timer" && (
              <>
            <div className="setting">
              <span className="setting__label">Sound when done</span>
              <div className="segmented" role="group" aria-label="Sound when done">
                <button
                  type="button"
                  className={`segmented__opt${chime ? " segmented__opt--active" : ""}`}
                  aria-pressed={chime}
                  onClick={() => {
                    onChimeChange(true);
                    playChime(chimeSound); // preview, so the choice is audible right away
                  }}
                >
                  On
                </button>
                <button
                  type="button"
                  className={`segmented__opt${!chime ? " segmented__opt--active" : ""}`}
                  aria-pressed={!chime}
                  onClick={() => onChimeChange(false)}
                >
                  Off
                </button>
              </div>
            </div>

            {/* Only worth showing once the sound is on — five options is a lot of modal
                to spend on a setting that's currently doing nothing. */}
            {chime && (
              <div className="setting setting--col">
                <span className="setting__label">Sound</span>
                <div className="soundpicker" role="group" aria-label="Sound">
                  {SOUNDS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`soundopt${chimeSound === s.id ? " soundopt--active" : ""}`}
                      aria-pressed={chimeSound === s.id}
                      onClick={() => {
                        onChimeSoundChange(s.id);
                        playChime(s.id); // preview the one just picked
                      }}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <span className="setting__hint">Pick one to hear it.</span>
              </div>
            )}

            {/* Device-local (localStorage), not synced. The new look opens on its start button, so
                there is nothing to remind of. */}
            {classic && <div className="setting setting--col">
              <div className="setting__row">
                <span className="setting__label">Remind me to start</span>
                <div className="segmented" role="group" aria-label="Remind me to start">
                  <button
                    type="button"
                    className={`segmented__opt${remindStart ? " segmented__opt--active" : ""}`}
                    aria-pressed={remindStart}
                    onClick={() => onRemindStartChange(true)}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    className={`segmented__opt${!remindStart ? " segmented__opt--active" : ""}`}
                    aria-pressed={!remindStart}
                    onClick={() => onRemindStartChange(false)}
                  >
                    Off
                  </button>
                </div>
              </div>
              <span className="setting__hint">
                When a Focus task is set but the timer isn't running, asks here in Focusbox after a few
                seconds, once a day. Never pops up over other apps, and stays quiet during Zoom and
                Google Meet calls.
              </span>
            </div>}

            {isTrayAvailable && (
              <div className="setting">
                <span className="setting__label">Timer in menu bar</span>
                <div className="segmented" role="group" aria-label="Timer in menu bar">
                  <button
                    type="button"
                    className={`segmented__opt${menubarTimer ? " segmented__opt--active" : ""}`}
                    aria-pressed={menubarTimer}
                    onClick={() => onMenubarTimerChange(true)}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    className={`segmented__opt${!menubarTimer ? " segmented__opt--active" : ""}`}
                    aria-pressed={!menubarTimer}
                    onClick={() => onMenubarTimerChange(false)}
                  >
                    Off
                  </button>
                </div>
              </div>
            )}
              </>
            )}

            {current === "guard" && guardAvailable && (
              /* Device-local like "Start on login": stored in localStorage, never synced. */
              <FocusGuardSettings
                prefs={guardPrefs}
                onChange={onGuardPrefsChange}
                onOpenStats={onOpenGuardStats}
                previewTask={guardPreviewTask}
                extras={guardExtras}
                onOpenConnections={() => setSection("connections")}
              />
            )}

            {current === "connections" && today && !demo && (
              paidOpen ? (
                <ConnectionsSettings onConnectionsChanged={today.onConnectionsChanged} atICloud={today.atICloud} />
              ) : (
                <>
                  {offer}
                  <StillConnected />
                </>
              )
            )}

            {current === "account" && !demo && <AccountSync sync={sync} />}
          </div>
        </div>

        <p className="modal__foot">
          Focusbox v{APP_VERSION}
          {onCheckUpdates && <UpdateCheck onCheck={onCheckUpdates} onInstall={onInstallUpdate} />}
        </p>
      </div>
    </div>
  );
}

// The dialog only exists while open, so every opening starts fresh on the requested
// section (General by default).
export default function Settings(props: Props) {
  return props.open ? <SettingsDialog {...props} /> : null;
}
