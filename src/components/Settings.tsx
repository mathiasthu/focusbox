import { useEffect, type CSSProperties } from "react";
import type { ThemeMode } from "../lib/theme";
import { ACCENTS, type AccentId } from "../lib/accent";
import { SUPPORT_URL, SUPPORT_EMAIL, APP_VERSION } from "../lib/config";
import { isSpotifyAvailable } from "../lib/spotify";
import { isTrayAvailable } from "../lib/tray";
import { isAutostartAvailable } from "../lib/autostart";
import { playChime, SOUNDS, type SoundId } from "../lib/chime";
import AccountSync from "./AccountSync";
import FocusGuardSettings from "./FocusGuardSettings";
import TodaySettings from "./TodaySettings";
import type { ComponentProps } from "react";
import type { GuardPrefs } from "../lib/focusGuard";
import type { GuardExtras } from "./FocusGuardSettings";
import type { SyncController } from "../hooks/useSync";

function isStripeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "stripe.com" || u.hostname.endsWith(".stripe.com"));
  } catch {
    return false;
  }
}

async function openExternal(url: string) {
  if (!isStripeUrl(url)) {
    console.error("Focusbox: refusing to open a non-Stripe URL.", url);
    return;
  }
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.location.assign(url);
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

const MODES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

interface Props {
  open: boolean;
  onClose: () => void;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  accent: AccentId;
  onAccentChange: (id: AccentId) => void;
  playerVisible: boolean;
  onPlayerVisibleChange: (visible: boolean) => void;
  showTasks: boolean;
  /** Today view is on: the local Tasks list is hidden whatever this switch says. */
  todayOn: boolean;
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
  demo: boolean;
  /** "Today view" section (desktop only; null hides it, e.g. in the web app). */
  today: ComponentProps<typeof TodaySettings> | null;
}

export default function Settings({
  open,
  onClose,
  themeMode,
  onThemeChange,
  accent,
  onAccentChange,
  playerVisible,
  onPlayerVisibleChange,
  showTasks,
  todayOn,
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
  demo,
  today,
}: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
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

        <h3 className="settings__group">Look</h3>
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

        <h3 className="settings__group">Panels</h3>
        <div className={`setting${todayOn ? " setting--col" : ""}`}>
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
          {todayOn && <span className="setting__hint">Hidden while Today view is on.</span>}
        </div>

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

        {isSpotifyAvailable && (
          <div className="setting">
            <span className="setting__label">Spotify player</span>
            <div className="segmented" role="group" aria-label="Spotify player">
              <button
                type="button"
                className={`segmented__opt${playerVisible ? " segmented__opt--active" : ""}`}
                aria-pressed={playerVisible}
                onClick={() => onPlayerVisibleChange(true)}
              >
                On
              </button>
              <button
                type="button"
                className={`segmented__opt${!playerVisible ? " segmented__opt--active" : ""}`}
                aria-pressed={!playerVisible}
                onClick={() => onPlayerVisibleChange(false)}
              >
                Off
              </button>
            </div>
          </div>
        )}

        {today && !demo && (
          <>
            <h3 className="settings__group">Today view</h3>
            <TodaySettings {...today} />
          </>
        )}

        <h3 className="settings__group">Timer</h3>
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

        {/* Device-local (localStorage), not synced. */}
        <div className="setting setting--col">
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
        </div>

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

        {guardAvailable && <h3 className="settings__group">Focus guard</h3>}
        {/* Device-local like "Start on login": stored in localStorage, never synced. */}
        {guardAvailable && (
          <FocusGuardSettings
            prefs={guardPrefs}
            onChange={onGuardPrefsChange}
            onOpenStats={onOpenGuardStats}
            previewTask={guardPreviewTask}
            extras={guardExtras}
          />
        )}

        {!demo && <h3 className="settings__group">Help</h3>}
        {!demo && (
          <div className="setting setting--col">
            <span className="setting__label">Enjoying Focusbox?</span>
            <button className="support" onClick={() => openExternal(SUPPORT_URL)}>
              <span className="support__heart">♥</span> Support Focusbox
            </button>
            <span className="setting__hint">
              It's free and the code is public — support is optional and always appreciated.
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

        {!demo && <h3 className="settings__group">Account &amp; sync</h3>}
        {!demo && <AccountSync sync={sync} />}

        <p className="modal__foot">Focusbox v{APP_VERSION}</p>
      </div>
    </div>
  );
}
