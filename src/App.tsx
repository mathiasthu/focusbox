import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadLater } from "./lib/loadLater";
import { applyZoom, getStoredZoom, storeZoom, zoomForKey, zoomSupported } from "./lib/zoom";
import { isReloadKey, reloadApp, restartApp } from "./lib/reload";
import { eligible } from "./lib/todayRank";
import { runningDesign, storeCircle, storedCircle, type Circle } from "./lib/design";
import { getTaskTopicsOn, storeTaskTopicsOn } from "./lib/taskTopics";
import type { Editor } from "@tiptap/react";
import Timer, { type TimerHandle } from "./components/Timer";
import StartTimerPrompt from "./components/StartTimerPrompt";
import { AutomationWarning } from "./components/AutomationPermissions";
import {
  getPromptUsedDay,
  getRemindStart,
  localDay,
  msUntilStartPrompt,
  nextIdleSince,
  shouldShowStartPrompt,
  storePromptUsedDay,
  storeRemindStart,
  type IdleSince,
} from "./lib/timerPrompt";
import TaskList from "./components/TaskList";
import HabitTracker from "./components/HabitTracker";
import HabitsPill from "./components/HabitsPill";
import UndoToast from "./components/UndoToast";
import SyncNotice from "./components/SyncNotice";
import PlanNotice from "./components/PlanNotice";
import { loadPlan, planOpen, usePlan } from "./lib/plan";
import { unfinished } from "./lib/planGate";
import { lastTodoist, ownListShows, rememberTodoist, todoistOn } from "./lib/ownList";
import { rememberOut } from "./lib/taskPanel";
import { usePlanGate } from "./hooks/usePlanGate";
import { usePlanTurn } from "./hooks/usePlanTurn";
import { useHabitDelete } from "./hooks/useHabitDelete";
import TodayColumn from "./components/TodayColumn";
import UpNextCard from "./components/UpNextCard";
import AskBar from "./components/AskBar";
import { useLeftDrawer } from "./hooks/useLeftDrawer";
import { useToday } from "./hooks/useToday";
import { useNotesThree } from "./hooks/useNotesThree";
import { useNotesPlan } from "./hooks/useNotesPlan";
import { useMedia } from "./hooks/useMedia";
import { CONNECT_BOXES, CONNECT_WAITING, errorText, getBridge, newRequestId } from "./lib/todayBridge";
import {
  getLeftTab,
  getTodayEnabled,
  getDayStyle,
  getTodayModel,
  getNotesMode,
  getAskOn,
  storeNotesMode,
  storeAskOn,
  storeLeftTab,
  storeTodayEnabled,
  storeDayStyle,
  storeTodayModel,
  todayAvailable,
  type LeftTab,
  type NotesMode,
  type DayStyle,
  type TodayModel,
} from "./lib/todaySettings";
import MobileNotesChecklist from "./components/MobileNotesChecklist";
import Notes, { LINE_DRAG_MIME } from "./components/Notes";
import ColumnDividers, { useColumnLayout } from "./components/ColumnDividers";
import FocusCard from "./components/FocusCard";
import CrossedOffPrompt from "./components/CrossedOffPrompt";
import type { SettingsSectionId } from "./lib/settingsSections";
import UpdateBanner from "./components/UpdateBanner";
import GoogleAsk from "./components/GoogleAsk";
import NewTaskGuard from "./components/NewTaskGuard";
import { checkAndDownload, restartToApply, updatesSupported } from "./lib/updater";
import {
  checkReason,
  focusCheckDue,
  showUpdatePopup,
  timerBusy,
  TICK_MS,
  type LaterChoice,
  type ReadyUpdate,
} from "./lib/updateSchedule";
import {
  flushState,
  isTauri,
  knowStoredNotes,
  loadState,
  onOtherTabSaved,
  readBrowserState,
  restoreNotesAside,
  savePending,
  saveState,
  watchOverwrites,
  watchSaving,
  type NotesDoc,
  type NoteEdit,
} from "./lib/store";
import ErrorScreen from "./components/ErrorScreen";
import { getFocusedTask, clearFocused, markFocusedDone, clearDone } from "./lib/focusedLine";
import { addThought, focusedLine } from "./lib/notesLater";
import { adoptLines, focusPicked, pickedLines, setPickedDone, tidyPicks, unpick } from "./lib/pickedLines";
import { norm } from "./lib/notesThree";
import type { FoundLine } from "./components/dot/DoThis";
import { clockAfterDone, planTaskStart } from "./lib/timerStart";
import type { DotTask } from "./lib/dotTasks";
import type { StartFromOutside } from "./components/dot/DotView";
import type { Added } from "./components/dot/DotCore";
import type { SyncedTask } from "./lib/syncTypes";
import { newTaskId, reconcileTasks, visibleTasks, type VisibleTask } from "./lib/taskMap";
import { takeParked, withParked, type Parked } from "./lib/parked";
import { tasksFromOtherTab } from "./lib/merge";
import { appendTaskLines } from "./lib/notesEdit";
import { addLinesToNotes } from "./lib/notesAsk";
import { useSync } from "./hooks/useSync";
import { guardWebReload } from "./lib/webUpdates";
import {
  applyTheme,
  getPhoneMode,
  getStoredMode,
  PHONE_QUERY,
  storePhoneMode,
  storeMode,
  usesPhoneTheme,
  type ThemeMode,
} from "./lib/theme";
import {
  applyAccent,
  getStoredAccent,
  storeAccent,
  type AccentId,
} from "./lib/accent";
import { getPlayerVisible, storePlayerVisible } from "./lib/spotify";
import { getShowTasks, storeShowTasks } from "./lib/tasksVisibility";
import { getHabitsEnabled, getPhoneHabitsEnabled, storeHabitsEnabled, storePhoneHabitsEnabled } from "./lib/habitsVisibility";
import { flushHabits, loadHabits, saveHabits, watchHabitSaving, type HabitSaveIssue } from "./lib/habitsStore";
import { dayKey, toggleDisplayedDay, type Habit } from "./lib/habits";
import { getMenubarTimer, storeMenubarTimer } from "./lib/trayVisibility";
import {
  getChime,
  storeChime,
  getChimeSound,
  storeChimeSound,
  playChime,
  normalizeSoundId,
  type SoundId,
} from "./lib/chime";
import {
  initTray,
  setTrayTitle,
  destroyTray,
  trayTitleFor,
  isTrayAvailable,
  setTrayGuardHandlers,
} from "./lib/tray";
import {
  getAutostartEnabled,
  setAutostartEnabled,
  isAutostartAvailable,
} from "./lib/autostart";
import { isDemo } from "./lib/demo";
import {
  addOverride,
  buildGuardConfig,
  getGuardOffer,
  getGuardPrefs,
  isGuardSupported,
  loadGuardLists,
  logNewTask,
  guardParked,
  parkTask,
  pushGuardConfig,
  saveAllowOverrides,
  storeGuardProjects,
  getAlwaysAllow,
  storeAlwaysAllow,
  getPausedUntil,
  storePausedUntil,
  pauseUntil,
  type AlwaysAllow,
  storeGuardOffer,
  storeGuardPrefs,
  timerStateFromStatus,
  normalizeTaskKey,
  type AllowOverrides,
  type GuardLists,
  type GuardPrefs,
  guardInMeeting,
  guardTask,
} from "./lib/focusGuard";
import {
  buildStartConfig,
  getStartMemory,
  normalizeStartMemory,
  planStartTimer,
  resumeStart,
  stoppedToday,
  storeStartMemory,
  todayFacts,
  type StartMemory,
} from "./lib/startNudge";
import { SettingsIcon } from "./components/icons";

// Kept out of the startup bundle; fetched in the background a few seconds after launch
// (see the preload effect in App), so they are there by the time they are opened.
const Settings = loadLater(() => import("./components/Settings"));
const GuardStats = loadLater(() => import("./components/GuardStats"));
const TasksTab = loadLater(() => import("./components/TasksPanel"));
// The new look. Fetched at once when it is the one that shows, never otherwise: it is the default,
// but the phone page draws its own screens.
const DotView = loadLater(() => import("./components/dot/DotView"));
if (runningDesign === "dot" && !usesPhoneTheme()) void DotView.preload();
const PRELOAD_AFTER_MS = 3000;
const NO_TASKS: VisibleTask[] = [];
/** How long "Saved in your tasks" can be undone. */
const PARKED_MS = 6000;

export default function App() {
  const demo = isDemo();
  const [loaded, setLoaded] = useState(false);
  // The stored notes can't be opened: the recovery screen shows instead, and nothing is saved.
  const [notesDamaged, setNotesDamaged] = useState(false);
  const [saveFailing, setSaveFailing] = useState(false);
  const [habitSaveIssue, setHabitSaveIssue] = useState<HabitSaveIssue>(null);
  const phoneSize = useMedia(PHONE_QUERY);
  const mobileWeb = !isTauri && phoneSize;
  // The new look (Settings > General, after a restart). Same data and same plumbing; only what is
  // drawn differs. The phone page and the demo keep the classic one.
  const dot = runningDesign === "dot" && !mobileWeb && !demo;
  const [tasks, setTasks] = useState<SyncedTask[]>([]);
  const [notesDoc, setNotesDoc] = useState<NotesDoc>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Section Settings opens on; undefined = General. Set by call sites that open it for a reason.
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | undefined>(undefined);
  const [settingsUnavailable, setSettingsUnavailable] = useState(false);
  // Asked for a section while Settings is already open: it starts again there.
  const [settingsOpened, setSettingsOpened] = useState(0);
  // Opened from "Connect iCloud Calendar": straight to its fields, which are below the fold.
  const [atICloud, setAtICloud] = useState(false);
  const openICloud = () => {
    void openSettings("connections");
    setAtICloud(true);
  };
  const openSettings = async (section?: SettingsSectionId) => {
    setAtICloud(false);
    // An old phone tab can outlive its Settings chunk. Never make the list
    // inert before we know the dialog can open.
    if (mobileWeb && !await Settings.preload()) {
      setSettingsUnavailable(true);
      return;
    }
    setSettingsUnavailable(false);
    setSettingsSection(section);
    setSettingsOpened((n) => n + 1);
    setSettingsOpen(true);
  };
  const [desktopMode, setDesktopMode] = useState<ThemeMode>(getStoredMode);
  const [phoneMode, setPhoneMode] = useState<ThemeMode>(getPhoneMode);
  const [phoneModeUnsaved, setPhoneModeUnsaved] = useState(false);
  const themeMode = mobileWeb ? phoneMode : desktopMode;
  const [accent, setAccent] = useState<AccentId>(getStoredAccent);
  // Interface zoom, device-local (zoom.ts). main.tsx applied the saved value at startup.
  const [zoom, setZoom] = useState<number>(getStoredZoom);
  const [playerVisible, setPlayerVisible] = useState<boolean>(getPlayerVisible);
  const [showTasks, setShowTasks] = useState<boolean>(getShowTasks);
  // Habit tracker. The habits themselves sync like tasks (their own "habits" blob, see
  // mergeHabits), whether or not the column is shown; only the on/off switch is
  // device-local (habitsVisibility.ts), and it is NOT in the settings blob. `habits` is
  // the full list including tombstones. `today` is the local day key, refreshed below so
  // the column rolls over at midnight while the app stays open.
  const [desktopHabits, setDesktopHabits] = useState(getHabitsEnabled);
  const [phoneHabits, setPhoneHabits] = useState(getPhoneHabitsEnabled);
  const habitsEnabled = mobileWeb ? phoneHabits : desktopHabits;
  const [habits, setHabits] = useState<Habit[]>([]);
  const habitsNow = useRef(habits);
  function putHabits(next: Habit[]) {
    habitsNow.current = next;
    setHabits(next);
  }
  const [today, setToday] = useState(() => dayKey(new Date()));
  // Today view (desktop only, default Off). Device-local like the habits switch, never
  // synced. Secrets stay in the Keychain behind today.rs; see lib/todaySettings.ts.
  const [todayEnabled, setTodayEnabled] = useState<boolean>(getTodayEnabled);
  const [todayModel, setTodayModel] = useState<TodayModel>(getTodayModel);
  const [dayStyle, setDayStyle] = useState<DayStyle>(getDayStyle);
  const [circle, setCircle] = useState<Circle>(storedCircle);
  const [notesMode, setNotesMode] = useState<NotesMode>(getNotesMode);
  const [askOn, setAskOn] = useState<boolean>(getAskOn);
  const [chatting, setChatting] = useState(false);
  const shortWindow = useMedia("(max-height: 849px)");
  // Topic labels in the Tasks tab (Haiku). Device-local and off by default, like the model choice.
  const [taskTopics, setTaskTopics] = useState<boolean>(getTaskTopicsOn);
  const changeTaskTopics = (on: boolean) => {
    setTaskTopics(on);
    storeTaskTopicsOn(on);
  };
  const [leftTab, setLeftTab] = useState<LeftTab>(getLeftTab);
  /** What to tell the user about connecting the calendar, or null. */
  const [calConnect, setCalConnect] = useState<string | null>(null);
  /** What Focusbox asks Google for is on screen, before the sign-in opens. */
  const [askGoogle, setAskGoogle] = useState(false);
  const calConnectSeq = useRef(0);
  const [menubarTimer, setMenubarTimer] = useState<boolean>(getMenubarTimer);
  const [chime, setChime] = useState<boolean>(getChime);
  const [chimeSound, setChimeSound] = useState<SoundId>(getChimeSound);
  // Launch at login. Not persisted or synced — the OS registration is the state,
  // so this is hydrated from the OS on mount (see the effect below).
  const [autostart, setAutostart] = useState(false);
  // Latest tray display string, derived from Timer's onTick — null means "icon only".
  // A ref, not state: it changes every second while the timer runs, and as state it
  // made the whole app (notes, calendar, tasks) redraw every second.
  const trayTextRef = useRef<string | null>(null);
  const menubarTimerRef = useRef(false);
  // A downloaded update waiting for "Update and restart", and when "Later" was tapped for it.
  const [updateReady, setUpdateReady] = useState<ReadyUpdate | null>(null);
  const [updateLater, setUpdateLater] = useState<LaterChoice | null>(null);
  // When the last update check started (launch, timer, wake, window to front or Settings).
  const lastUpdateCheck = useRef<number | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState(false);
  const editorRef = useRef<Editor | null>(null);
  const [lineDragging, setLineDragging] = useState(false);
  // The newest notes and tasks, for sync and for handlers that run a moment after the render they
  // came from. Set together with the state and nowhere else: a render that was already under way
  // must not put an older version back.
  const notesNow = useRef<NotesDoc>(notesDoc);
  const noteEdit = useRef<NoteEdit | undefined>(undefined);
  function putNotes(next: NotesDoc, edit?: NoteEdit) {
    noteEdit.current = edit;
    notesNow.current = next;
    setNotesDoc(next);
  }
  const tasksNow = useRef<SyncedTask[]>(tasks);
  function putTasks(next: SyncedTask[]) {
    tasksNow.current = next;
    setTasks(next);
  }
  const takeNotes = useRef<((doc: NotesDoc) => boolean) | null>(null);
  const focusTask = getFocusedTask(notesDoc);
  // "Start the timer for this task?" (in-app only). Device-local preference.
  const timerRef = useRef<TimerHandle>(null);
  const [remindStart, setRemindStart] = useState<boolean>(getRemindStart);
  const [idleSince, setIdleSince] = useState<IdleSince | null>(null);
  const [promptUsedDay, setPromptUsedDay] = useState<string | null>(getPromptUsedDay);
  const [inMeeting, setInMeeting] = useState(false);
  const [promptNow, setPromptNow] = useState(() => Date.now());
  // Focus guard (macOS desktop only). Device-local, never synced — see focusGuard.ts.
  const [guardSupported, setGuardSupported] = useState(false);
  const [guardHeard, setGuardHeard] = useState(false); // its events arrive here
  const [guardPrefs, setGuardPrefs] = useState<GuardPrefs>(getGuardPrefs);
  // What was added per task and the user's projects. Null until both are read: no config goes to
  // the watcher before that, or it would question sites that are allowed.
  const [guardLists, setGuardLists] = useState<GuardLists | null>(null);
  // The offer on the focus screen (dot/DriftOffer.tsx): what was answered, and whether the guard waits
  // because its questions are still open.
  const [guardOffer, setGuardOffer] = useState(getGuardOffer);
  const [guardHeld, setGuardHeld] = useState(false);
  // A task on the clock that is in neither Todoist nor the notes: typed on the start screen, or from
  // Focusbox's own list.
  const [ownOnClock, setOwnOnClock] = useState<string | null>(null);
  // Apps/sites on task for every task, and "Pause guard". Device-local (localStorage).
  const [alwaysAllow, setAlwaysAllow] = useState<AlwaysAllow>(getAlwaysAllow);
  const [pausedUntil, setPausedUntil] = useState<number>(() => getPausedUntil());
  // Start nudge memory (stopped / snoozed / snoozes in a row), owned by Rust, kept on this Mac.
  const [startMemory, setStartMemory] = useState<StartMemory>(getStartMemory);
  // Id of the last freshness request from the guard; changing it is the answer.
  const [startFreshId, setStartFreshId] = useState(0);
  const [timerStatus, setTimerStatus] = useState("set timer");
  const [timerEndsAt, setTimerEndsAt] = useState<number | null>(null);
  const [guardStatsOpen, setGuardStatsOpen] = useState(false);
  // A different line was asked to become the focus while the current one is unfinished.
  const [newTaskPrompt, setNewTaskPrompt] = useState<{ pos: number; text: string } | null>(null);
  const guardOn = guardSupported && guardPrefs.enabled;

  // Cloud sync (optional). getLocal reads current state; onMerged applies a merged
  // result back. The hook keeps both in refs, so passing fresh closures each render
  // is safe and avoids stale state.
  const sync = useSync({
    enabled: loaded && !demo,
    getLocal: () => ({
      tasks: tasksNow.current,
      notesDoc: notesNow.current,
      noteEdit: noteEdit.current,
      editingNotes: !!editorRef.current?.isFocused,
      habits: habitsNow.current,
      settings: { theme: desktopMode, accent, spotifyEnabled: playerVisible, showTasks, menubarTimer, chime, chimeSound },
    }),
    onMerged: (m) => {
      // Only touch state that actually changed, so a no-op sync (e.g. window focus)
      // doesn't churn re-renders or persistence.
      if (JSON.stringify(m.tasks) !== JSON.stringify(tasksNow.current)) {
        putTasks(m.tasks);
        saveState({ tasks: m.tasks });
      }
      if (JSON.stringify(m.notesDoc) !== JSON.stringify(notesNow.current)) {
        // The editor first, and in the same breath: were it to follow with the next render, a key
        // pressed in between would send the old text out as the newest. The tick baseline moves
        // with it (onExternalApplied), so the next key isn't a wrong tick or untick either.
        if (takeNotes.current?.(m.notesDoc) !== false) {
          putNotes(m.notesDoc);
          saveState({ notesDoc: m.notesDoc });
        } else void keepBoth(m.notesDoc);
      }
      // Raw setter + save, no notify (no sync loop). Safe against habitsStore's loadOk
      // gate: sync is only enabled once `loaded` is set, which waits for loadHabits, so a
      // merge can't land before the local list was read and folded into getLocal. If that
      // load failed, saveHabits stays a no-op and the unreadable stored value is left as
      // it is; the merged list is shown for this session but not written.
      if (JSON.stringify(m.habits) !== JSON.stringify(habitsNow.current)) {
        putHabits(m.habits);
        saveHabits(m.habits);
      }
      // Apply merged settings via the RAW setters (no notify → no sync loop).
      if (m.settings.theme !== desktopMode) setDesktopMode(m.settings.theme as ThemeMode);
      if (m.settings.accent !== accent) setAccent(m.settings.accent as AccentId);
      if (m.settings.spotifyEnabled !== playerVisible) setPlayerVisible(m.settings.spotifyEnabled);
      if (m.settings.showTasks !== showTasks) setShowTasks(m.settings.showTasks);
      if (m.settings.menubarTimer !== menubarTimer) setMenubarTimer(m.settings.menubarTimer);
      if (m.settings.chime !== chime) setChime(m.settings.chime);
      if (m.settings.chimeSound !== chimeSound) setChimeSound(normalizeSoundId(m.settings.chimeSound));
    },
  });

  /** The editor couldn't take a note from another device: a backup copy of that one first, then
   *  what is on the screen goes on as the newest version. */
  async function keepBoth(other: NotesDoc) {
    try {
      await sync.keepNotesCopy(other, Date.now());
    } catch (e) {
      console.error("Focusbox: couldn't keep a copy of the note from another device.", e);
    }
    sync.notifyNotesChanged(Date.now());
  }

  /** Settings > General: notes that were set aside on the recovery screen come back. */
  function restoreAside(at: number): Promise<void> {
    return restoreNotesAside(at, notesNow.current, (doc) => {
      if (takeNotes.current?.(doc) === false) throw new Error("the editor is busy");
      putNotes(doc);
      saveState({ notesDoc: doc });
      sync.notifyNotesChanged(Date.now());
    });
  }

  // Keep a draft through rotation past the phone breakpoint, only for this account.
  const phoneDraft = useMemo(() => ({ text: "" }), [sync.email]);

  // Two tabs of the web app without sync, or offline: what one saves, the other shows, or its next
  // key press would save its own old text over it. While sync works, that keeps the tabs in step.
  const syncFailed = useRef(false);
  // Also during the next try. A log-in that failed is not it: nobody is signed in then.
  if (sync.status !== "syncing") syncFailed.current = sync.status === "error" && sync.email !== null;
  const signedOut = sync.email === null && sync.status !== "syncing";
  const syncIdle = signedOut || sync.status === "paused" || sync.signInExpired || syncFailed.current;
  useEffect(() => {
    if (!loaded || !syncIdle || isTauri || demo) return;
    let stopped = false;
    // The tab may have slept through someone else signing in, and then what is stored is theirs:
    // it is neither shown here nor put together with this tab's.
    const follow = () => {
      if (!syncFailed.current) return take(false);
      sync.ownsStoredData().then(
        (ours) => ours && take(true),
        (e: unknown) => console.error("Focusbox: couldn't tell whose data is stored.", e),
      );
    };
    const take = (together: boolean) => {
      if (stopped) return;
      const stored = readBrowserState() ?? { tasks: [], notesDoc: null };
      if (stored.notesDamaged) return;
      // Something typed here that isn't saved yet is newer. It is saved in a moment, and the
      // other tab takes it then.
      if (!savePending("tasks")) {
        const tasks = together ? tasksFromOtherTab(stored.tasks, tasksNow.current) : stored.tasks;
        if (JSON.stringify(tasks) !== JSON.stringify(tasksNow.current)) putTasks(tasks);
        // Its list replaced this tab's in the storage: both together go back there.
        if (JSON.stringify(tasks) !== JSON.stringify(stored.tasks)) saveState({ tasks });
      }
      if (savePending("notesDoc") || JSON.stringify(stored.notesDoc) === JSON.stringify(notesNow.current)) return;
      if (takeNotes.current?.(stored.notesDoc) === false) return;
      putNotes(stored.notesDoc);
      knowStoredNotes(stored.notesDoc);
      void sync.tookOtherTabsNote(stored.notesDoc); // for when sync starts again
    };
    const stop = onOtherTabSaved(follow);
    follow(); // and what was saved before this tab began to listen
    return () => {
      stopped = true;
      stop();
    };
  }, [loaded, syncIdle]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Your last changes aren't saved": until a save works again. And in a browser with two tabs
  // that sync, but couldn't yet: what the other one typed becomes a backup copy.
  useEffect(() => {
    watchSaving(setSaveFailing);
    watchHabitSaving(setHabitSaveIssue);
    watchOverwrites((doc) => {
      sync.keepOverwrittenNote(doc).catch((e: unknown) => {
        console.error("Focusbox: couldn't keep a copy of the note from another tab.", e);
      });
    });
    return () => {
      watchSaving(null);
      watchHabitSaving(null);
      watchOverwrites(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Hydrate persisted state once on mount.
  useEffect(() => {
    let active = true;
    // Habits load with the rest (never rejects), so `loaded` also means the habit list is
    // in state and a later change can't be saved over data that hadn't been read yet.
    Promise.all([loadState(), loadHabits()]).then(([state, savedHabits]) => {
      if (!active) return;
      if (state.notesDamaged) return setNotesDamaged(true); // never `loaded`: no sync, no saves
      putTasks(state.tasks);
      putNotes(state.notesDoc, state.noteEdit);
      notesThree.baseline(state.notesDoc);
      putHabits(savedHabits);
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // App updates (desktop only; no-ops in the browser): check on launch, every 30 minutes,
  // after the machine wakes from sleep and when the window comes to the front, downloading
  // quietly (updateSchedule.ts, updater.ts). A one-minute tick drives the timed checks: a
  // tick that comes far too late means the machine slept.
  const runUpdateCheck = useCallback(async (): Promise<string | null> => {
    lastUpdateCheck.current = Date.now();
    const info = await checkAndDownload();
    if (!info) return null;
    setUpdateReady({ version: info.version, foundAt: Date.now() });
    setUpdateError(false);
    return info.version;
  }, []);
  useEffect(() => {
    if (demo) return;
    let lastTick: number | null = null;
    const tick = () => {
      const now = Date.now();
      const reason = checkReason(now, lastUpdateCheck.current, lastTick);
      lastTick = now;
      if (reason) void runUpdateCheck();
    };
    const onFront = () => {
      if (document.visibilityState === "hidden") return;
      if (focusCheckDue(Date.now(), lastUpdateCheck.current)) void runUpdateCheck();
    };
    tick();
    const t = window.setInterval(tick, TICK_MS);
    window.addEventListener("focus", onFront);
    document.addEventListener("visibilitychange", onFront);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", onFront);
      document.removeEventListener("visibilitychange", onFront);
    };
  }, [demo, runUpdateCheck]);
  // Fetch the parts kept out of the startup bundle once the app has settled.
  useEffect(() => {
    const t = window.setTimeout(() => {
      void Settings.preload();
      void GuardStats.preload();
      void TasksTab.preload();
    }, PRELOAD_AFTER_MS);
    return () => window.clearTimeout(t);
  }, []);
  // "Check for updates" in Settings: check now, and if one is found show it even after "Later".
  const checkUpdatesNow = useCallback(async (): Promise<string | null> => {
    const version = await runUpdateCheck();
    if (version) setUpdateLater(null);
    return version;
  }, [runUpdateCheck]);

  // Keep the synced desktop choice separate, including when a browser resizes.
  useEffect(() => storeMode(desktopMode), [desktopMode]);

  useLayoutEffect(() => {
    applyTheme(themeMode);
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (themeMode === "system") applyTheme("system");
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [themeMode]);

  // Apply + persist the accent color whenever it changes.
  useEffect(() => {
    applyAccent(accent);
    storeAccent(accent);
  }, [accent]);

  // The Spotify player is gone (0.2.44). Its synced setting is still carried, unchanged,
  // so a device on an older version keeps its own choice.
  useEffect(() => {
    storePlayerVisible(playerVisible);
  }, [playerVisible]);

  // Persist the "show tasks" preference.
  useEffect(() => {
    storeShowTasks(showTasks);
  }, [showTasks]);

  // Persist the Today view preferences (device-local).
  useEffect(() => {
    storeTodayEnabled(todayEnabled);
  }, [todayEnabled]);
  useEffect(() => {
    storeTodayModel(todayModel);
  }, [todayModel]);
  useEffect(() => {
    storeDayStyle(dayStyle);
  }, [dayStyle]);
  useEffect(() => {
    storeNotesMode(notesMode);
    storeAskOn(askOn);
  }, [notesMode, askOn]);
  useEffect(() => {
    storeLeftTab(leftTab);
  }, [leftTab]);

  function changeHabitsEnabled(on: boolean) {
    if (mobileWeb) {
      setPhoneHabits(on);
      storePhoneHabitsEnabled(on);
    } else {
      setDesktopHabits(on);
      storeHabitsEnabled(on);
    }
  }

  // Keep `today` right while the app stays open for days: re-check every minute and
  // whenever the window regains focus. Same-string updates are no-ops, so this is cheap.
  // Only runs while the tracker is on.
  useEffect(() => {
    if ((!habitsEnabled && !dot) || demo) return;
    const refresh = () => setToday(dayKey(new Date()));
    refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [habitsEnabled, demo, dot]);

  // Persist the "menubar timer" preference.
  useEffect(() => {
    storeMenubarTimer(menubarTimer);
  }, [menubarTimer]);

  // Persist the "timer sound" preferences (on/off + which sound).
  useEffect(() => {
    storeChime(chime);
  }, [chime]);
  useEffect(() => {
    storeChimeSound(chimeSound);
  }, [chimeSound]);

  // Read the real login-item state once on mount (no-op off-desktop, where the
  // toggle isn't rendered anyway). Nothing writes here — if the user removed the
  // login item outside the app, the toggle reflects that rather than re-adding it.
  useEffect(() => {
    if (!isAutostartAvailable) return;
    let active = true;
    getAutostartEnabled().then((on) => {
      if (active) setAutostart(on);
    });
    return () => {
      active = false;
    };
  }, []);

  // Focus guard: is it available here (macOS desktop), this machine's per-task allow-list
  // additions and the user's projects. All no-op off-Tauri.
  useEffect(() => {
    let active = true;
    isGuardSupported().then((ok) => {
      if (active) setGuardSupported(ok);
    });
    void loadGuardLists().then((l) => {
      if (active) setGuardLists(l);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    storeGuardPrefs(guardPrefs);
  }, [guardPrefs]);
  function answerGuardOffer(yes: boolean) {
    setGuardOffer(yes ? "yes" : "no");
    storeGuardOffer(yes ? "yes" : "no");
    if (yes) setGuardPrefs((p) => (p.enabled ? p : { ...p, enabled: true }));
  }
  // On without the offer (in Settings, or since before there was one): nothing left to offer, also not
  // after it is turned off again.
  useEffect(() => {
    if (guardOn && guardOffer !== "yes") answerGuardOffer(true);
  }, [guardOn, guardOffer]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the Rust watcher's picture current. Also runs on mount, which matters: the Rust
  // side starts from "off" on every launch and only learns the real state from here.
  const focusText = focusTask?.text ?? null;
  const focusDone = focusTask?.done ?? false;
  // "Focusbox <version> is available": never while a timer is running or paused (it waits
  // for the timer to end), and not for 4 hours after "Later" for that version.
  const updatePopup = showUpdatePopup(updateReady, updateLater, timerStatus, Date.now());
  // Local update test builds only (VITE_UPDATER_SELFTEST=1, see scripts/updater-test/):
  // press "Update and restart" by itself so a real update-and-relaunch can be checked end to end.
  // Vite turns the condition into a constant, so normal builds drop this entirely.
  useEffect(() => {
    if (import.meta.env.VITE_UPDATER_SELFTEST !== "1" || !updatePopup) return;
    const t = window.setTimeout(() => void restartToUpdate(), 3000);
    return () => window.clearTimeout(t);
  }, [updatePopup]); // eslint-disable-line react-hooks/exhaustive-deps
  const guardTimer = timerStateFromStatus(timerStatus);

  // ---- "Start the timer for this task?" (main window only, never a popup) ----
  const startCardKey = focusTask && !focusTask.done && focusTask.text.trim() ? normalizeTaskKey(focusTask.text) : null;
  useEffect(() => {
    storeRemindStart(remindStart);
  }, [remindStart]);
  // When this card started waiting on an idle timer; a new card or a started timer resets it.
  useEffect(() => {
    setIdleSince((prev) => nextIdleSince(prev, startCardKey, timerStatus, Date.now()));
  }, [startCardKey, timerStatus]);
  const startPromptInput = {
    enabled: remindStart && !mobileWeb && !dot,
    cardKey: startCardKey,
    timerStatus,
    idleSince,
    usedDay: promptUsedDay,
    inMeeting,
    now: promptNow,
  };
  const startPromptVisible = shouldShowStartPrompt(startPromptInput);
  // Once a day: when it has been on screen and goes away (Start timer, Not now, the timer
  // started elsewhere, the card changed), it is used up until tomorrow. A call hiding it
  // doesn't count.
  const markPromptUsed = useCallback(() => {
    const today = localDay(Date.now());
    setPromptUsedDay(today);
    storePromptUsedDay(today);
  }, []);
  const promptWasVisible = useRef(false);
  useEffect(() => {
    if (promptWasVisible.current && !startPromptVisible && !inMeeting) markPromptUsed();
    promptWasVisible.current = startPromptVisible;
  }, [startPromptVisible, inMeeting, markPromptUsed]);
  // In a Zoom / Meet call it holds back. Asked only while it is about to show (or showing),
  // then every 30s, so nothing polls when it couldn't appear anyway.
  const startPromptDue = shouldShowStartPrompt({ ...startPromptInput, inMeeting: false });
  useEffect(() => {
    if (!startPromptDue || !guardSupported) {
      setInMeeting(false);
      return;
    }
    let live = true;
    const check = () => void guardInMeeting().then((m) => live && setInMeeting(m));
    check();
    const t = window.setInterval(check, 30_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [startPromptDue, guardSupported]);
  // One timer to re-render when the 20s are up (nothing else ticks while the timer is idle).
  const startPromptWait = msUntilStartPrompt({ ...startPromptInput, now: Date.now() });
  useEffect(() => {
    if (startPromptWait === null) return;
    const t = window.setTimeout(() => setPromptNow(Date.now()), startPromptWait + 50);
    return () => window.clearTimeout(t);
  }, [startPromptWait === null, idleSince?.since, idleSince?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    storeAlwaysAllow(alwaysAllow);
  }, [alwaysAllow]);

  // Persist the pause (it survives a restart), and drop it when it runs out so Settings
  // stops saying "Paused until". Rust resumes on its own clock either way.
  useEffect(() => {
    storePausedUntil(pausedUntil);
    if (!pausedUntil) return;
    const t = window.setTimeout(() => setPausedUntil(0), Math.max(0, pausedUntil - Date.now()) + 500);
    return () => window.clearTimeout(t);
  }, [pausedUntil]);

  // The tray menu's "Pause focus guard" items (macOS menubar). Not on the nudge, ever.
  useEffect(() => {
    if (!guardSupported) return;
    setTrayGuardHandlers({
      pause: (minutes) => setPausedUntil(pauseUntil(Date.now(), minutes)),
      resume: () => setPausedUntil(0),
    });
    return () => setTrayGuardHandlers(null);
  }, [guardSupported]);

  // Create/destroy the macOS tray item as the setting is toggled (no-op off-mac/web).
  useEffect(() => {
    if (!isTrayAvailable || !menubarTimer) {
      destroyTray();
      return;
    }
    initTray();
    return () => {
      destroyTray();
    };
  }, [menubarTimer]);

  // Turning the menubar timer on shows the current title straight away; after that
  // handleTimerTick pushes each change itself.
  useEffect(() => {
    menubarTimerRef.current = menubarTimer;
    if (!isTrayAvailable || !menubarTimer) return;
    setTrayTitle(trayTextRef.current);
  }, [menubarTimer]);

  // ---- task editing: reconcile the slim UI list into the canonical SyncedTask[] ----
  function updateTasks(next: VisibleTask[]) {
    const reconciled = reconcileTasks(tasksNow.current, next, Date.now());
    putTasks(reconciled);
    saveState({ tasks: reconciled });
    sync.notifyTasksChanged();
  }

  function updateNotes(next: NotesDoc) {
    // A step of Today's 3 ticked or unticked here goes on to Todoist (only while Today is on).
    notesThree.noteChanged(next);
    putNotes(next);
    noteEdit.current = sync.notifyNotesChanged(Date.now(), mobileWeb);
    saveState({ notesDoc: next, noteEdit: noteEdit.current });
  }

  // End-of-session reset (fired only when the timer ran out): drop the marked
  // (completed) tasks, return the unmarked ones to the notepad as lines, and
  // leave the left task list empty.
  function handleTimeUpReset() {
    const visible = visibleTasks(tasks);
    if (visible.length === 0) return;
    const unmarked = visible.filter((t) => !t.done).map((t) => t.text);
    updateTasks([]);
    if (unmarked.length > 0) {
      // The notepad only picks up an external doc change while it is NOT focused
      // (see the effect in Notes.tsx). On macOS WebKit, clicking the timer's
      // Reset button does NOT blur a focused contenteditable, so blur it here —
      // otherwise the returned task lines would never render and the next
      // keystroke would overwrite them. Harmless no-op when nothing is focused.
      (document.activeElement as HTMLElement | null)?.blur();
      // Compose with clearFocused: on a time's-up Reset this runs right after
      // handleTimerReset in the same event, both reading the same stale notesDoc —
      // without composing, this write would resurrect the cleared focused attr.
      updateNotes(appendTaskLines(clearFocused(notesDoc), unmarked));
    }
  }

  // Core "focus this line" logic, shared by the drag-handle drop and the
  // toolbar button. The editor command mutates the doc, which flows back via
  // onUpdate → updateNotes. If the line was already done (struck / checked),
  // also clear that done state so it becomes the ACTIVE focus task rather
  // than an immediately-dead "done" card — both are a clear "focus on this"
  // signal.
  function focusLineAt(pos: number) {
    const editor = editorRef.current;
    if (!editor) return;
    // Focus guard: switching away from an unfinished Focus task goes through a prompt.
    if (guardOn && focusTask && !focusTask.done) {
      const node = editor.state.doc.nodeAt(pos);
      if (node && (node.type.name === "listItem" || node.type.name === "taskItem") && !node.attrs.focused) {
        setNewTaskPrompt({ pos, text: node.textContent });
        return;
      }
    }
    applyFocusLineAt(pos);
  }

  function applyFocusLineAt(pos: number) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.commands.setFocusedLineAt(pos);
    const withFocus = editor.getJSON() as NotesDoc;
    const cleared = clearDone(withFocus);
    if (cleared !== withFocus) {
      editor.commands.setContent(cleared, { emitUpdate: true });
    }
    // Marking a focus task is a terminal action on that line — collapse any
    // text selection and drop editor focus so the blue macOS selection doesn't
    // linger until the user clicks elsewhere. Deferred a frame: the setContent
    // above (and the toolbar button's own focus-preserving mousedown handling)
    // would otherwise restore the selection right after we clear it.
    requestAnimationFrame(() => {
      editor.commands.setTextSelection(editor.state.selection.from);
      editor.commands.blur();
      window.getSelection()?.removeAllRanges();
    });
  }

  // Drop from the notepad drag-handle: mark that line as the focus task.
  function handleFocusDrop(e: React.DragEvent) {
    e.preventDefault();
    setLineDragging(false);
    const raw = e.dataTransfer.getData(LINE_DRAG_MIME);
    if (!raw) return;
    const pos = Number(raw);
    if (!Number.isInteger(pos) || pos < 0) return;
    focusLineAt(pos);
  }

  // Card ✓/✕: write done into the note (strike/check), keep the card until reset.
  // Blur first: Notes only applies external doc changes while unfocused (see the
  // isFocused guard in Notes.tsx), same trick as handleTimeUpReset.
  function handleFocusDone() {
    (document.activeElement as HTMLElement | null)?.blur();
    updateNotes(markFocusedDone(notesDoc));
  }

  // Any user Reset clears the focus task (highlight + card). Done strikethrough
  // stays in the note — clearFocused only drops the attribute.
  function handleTimerReset() {
    // A reset ends the Today view's "On the timer" state too.
    todayView.setActiveId(null);
    if (!focusTask) return;
    (document.activeElement as HTMLElement | null)?.blur();
    updateNotes(clearFocused(notesDoc));
  }

  // Settings changes from the UI: set state AND tell sync (merged-remote changes use
  // the raw setters in onMerged, which don't notify).
  function changeTheme(mode: ThemeMode) {
    if (mobileWeb) {
      setPhoneMode(mode);
      setPhoneModeUnsaved(!storePhoneMode(mode));
      return;
    }
    setDesktopMode(mode);
    sync.notifySettingsChanged(Date.now(), true);
  }
  const changeZoom = useCallback((z: number) => {
    setZoom(z);
    storeZoom(z);
    void applyZoom(z);
  }, []);
  // Cmd + / Cmd - / Cmd 0 (Ctrl on Windows), like a browser or Claude.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    if (!zoomSupported()) return;
    const mac = /\bMac/i.test(navigator.userAgent || "");
    const onKey = (e: KeyboardEvent) => {
      const next = zoomForKey(e, zoomRef.current, mac);
      if (next === null) return;
      e.preventDefault();
      if (next !== zoomRef.current) changeZoom(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changeZoom]);

  // Reload: Cmd/Ctrl+R (Shift too) here, and View > Reload in the macOS menu (lib.rs sends
  // "focusbox-reload"). Both save what is still waiting first (reload.ts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isReloadKey(e)) return;
      e.preventDefault();
      void reloadApp();
    };
    window.addEventListener("keydown", onKey);
    let unlisten: (() => void) | null = null;
    let live = true;
    if ("__TAURI_INTERNALS__" in window) {
      void import("@tauri-apps/api/event").then(({ listen }) =>
        listen("focusbox-reload", () => void reloadApp()).then((u) => {
          if (live) unlisten = u;
          else u();
        }),
      );
    }
    return () => {
      live = false;
      window.removeEventListener("keydown", onKey);
      unlisten?.();
    };
  }, []);

  function changeAccent(id: AccentId) {
    setAccent(id);
    sync.notifySettingsChanged(Date.now());
  }
  // Saved from here, not from an effect on `habits`: an effect would also write the
  // empty initial value. Notifies sync like updateTasks does.
  function updateHabits(next: Habit[]) {
    putHabits(next);
    saveHabits(next);
    sync.notifyHabitsChanged();
  }
  // Dated buttons edit the day they show. The phone's undated row follows
  // the local clock if the page has just come back after midnight.
  function toggleHabitDate(expected: Habit, date?: string) {
    const now = Date.now();
    const day = date ?? dayKey(new Date(now));
    if (!date && day !== today) setToday(day);
    const current = habitsNow.current;
    const next = toggleDisplayedDay(current, expected, day, now, date ?? today);
    if (next !== current) updateHabits(next);
  }

  // Undoable habit delete: the tombstone is only written once the 5s Undo window passes
  // (or the page hides), because a tombstone is final in sync. See useHabitDelete.
  const habitDelete = useHabitDelete(habits, updateHabits, () => void flushHabits());

  // The paid plan: the calendars, Todoist, suggestions and Ask. Locked here and nowhere else: without
  // it the Today view is off. The user's own switch is left alone, so it all returns with the plan.
  const plan = usePlan();
  const hasToday = todayAvailable && !mobileWeb && !demo;
  const paidOpen = usePlanGate(plan, {
    flush: () => todayView.flushDone(),
    calm: () =>
      timerStatus === "set timer" &&
      !todayView.pendingDone &&
      todayView.completingIds.length === 0 &&
      !todayView.ranking && // it is being paid for
      !notesThree.busy() &&
      !unfinished(document),
  });
  // Today view. With the switch Off (the default) `todayOn` is false and useToday does
  // nothing: no Keychain read, no network call, no timer, and none of its UI renders.
  const todayOn = todayEnabled && paidOpen && hasToday;
  const leftDrawer = useLeftDrawer(todayOn);
  const todayView = useToday(todayOn, todayModel, (rows) => notesThree.run(rows));
  // Where the tasks are: in Todoist, or in Focusbox's own list.
  const [todoistBefore, setTodoistBefore] = useState(() => lastTodoist() ?? (todayEnabled && planOpen(plan)));
  const todoist = todoistOn(todayView.status, todoistBefore);
  const todoistRead = !!todayView.status && !todayView.status.todoistUnread;
  useEffect(() => {
    if (!todoistRead) return;
    setTodoistBefore(todoist);
    rememberTodoist(todoist);
  }, [todoistRead, todoist]);
  const ownList = ownListShows(todayOn, todoist);
  // The plan begins: show what it is for. After a sign-up the recovery key is read first.
  const [welcome, setWelcome] = useState(false);
  const planTurn = usePlanTurn({
    plan,
    open: paidOpen,
    signedOut: loadPlan()?.account === "",
    begins: () => setWelcome(hasToday),
  });
  useEffect(() => {
    if (!welcome || sync.recoveryKey) return;
    setWelcome(false);
    setTodayEnabled(true);
    void openSettings("connections");
  }, [welcome, sync.recoveryKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Today's 3 in Notes: write the confirmed three into the notes, sync step ticks to Todoist,
  // jump to a task's line when its timer starts.
  const notesThree = useNotesThree({
    enabled: todayOn,
    // The new look has no steps, and nothing is copied into the notes.
    mode: dot ? "off" : notesMode,
    editorRef,
    status: todayView.status,
    tasks: todayView.tasks,
    three: todayView.three.three,
  });
  // The user's own list in the notes: it wins over the suggestions, and a line crossed off there
  // can be a task that is still open in Todoist.
  const openTasks = useMemo(
    () => (todayView.ranked ?? []).filter((r) => r.task.id !== todayView.pendingDone?.item.task.id),
    [todayView.ranked, todayView.pendingDone],
  );
  const notesPlan = useNotesPlan({
    ready: (todayOn || dot) && loaded,
    doc: notesDoc,
    day: todayOn ? todayView.today : today,
    tasks: openTasks,
  });
  // The new look works with the line itself, without the points under it.
  const dotFocus = useMemo(() => (dot ? focusedLine(notesDoc) : null), [dot, notesDoc]);
  const dotPicked = useMemo(() => (dot ? pickedLines(notesDoc) : []), [dot, notesDoc]);
  // At the start and on a new day a finished line is a plain note again.
  const dotDay = todayOn ? todayView.today : today;
  useEffect(() => {
    if (dot && loaded) dotNotes(tidyPicks);
  }, [dot, loaded, dotDay]); // eslint-disable-line react-hooks/exhaustive-deps
  const dotStart = useRef<StartFromOutside | null>(null);
  const dotTake = useRef<((pos: number) => void) | null>(null);
  const crossedOff = notesPlan.ask;
  const todayTaskOnTimer = !!todayView.current && todayView.activeId === todayView.current.task.id;
  // What the guard watches: an unfinished Focus line wins, else the Today task the timer
  // runs on (nothing here changes the config pushed for a notes Focus line alone).
  const timerTodayTitle =
    todayOn && todayView.activeId ? (todayView.ranked?.find((r) => r.task.id === todayView.activeId)?.title ?? null) : null;
  const guardTaskNow = guardTask(
    focusText === null ? null : { text: dotFocus?.text ?? focusText, done: focusDone },
    timerTodayTitle ?? ownOnClock,
  );
  useEffect(() => {
    if (timerStatus === "set timer") setOwnOnClock(null);
  }, [timerStatus]);
  // Start nudge: Today's facts and the remembered answers travel inside the guard config.
  // The push depends on the serialised payload, never on todayView objects (App re-renders
  // on every timer frame).
  const startFacts = todayFacts(
    todayOn ? todayView.three : null,
    todayView.current,
    todayView.activeId,
    todayView.loadedAt(),
    todayView.tasksDay ?? "",
    !dot, // the new look shows the user's own words only
  );
  useEffect(() => {
    if (!isTauri || (todayOn && !todayView.status)) return;
    const event = todayOn && todayView.status?.todoist ? "tasks-enabled" : "tasks-disabled";
    void import("@tauri-apps/api/event").then(({ emitTo }) => emitTo("tasks", event)).catch(() => {
      // No detached window is open.
    });
  }, [todayOn, todayView.status?.todoist]); // eslint-disable-line react-hooks/exhaustive-deps
  // Sent by the Tasks window when it is docked or closed on purpose. Quitting the app also ends that
  // window, but sends nothing, so it comes back next time. Listened to here, because the Tasks panel
  // is gone while the plan is, and the window can be closed then too.
  useEffect(() => {
    if (!isTauri) return;
    const off = import("@tauri-apps/api/event").then(({ listen }) => listen("tasks-docked", () => rememberOut(false)));
    return () => void off.then((stop) => stop());
  }, []);
  const startReady = todayOn && todayView.status?.todoist === true;
  const startConfig = buildStartConfig(
    guardPrefs,
    startReady,
    startFacts,
    startMemory,
    startFreshId,
    focusTask && !focusTask.done ? (dotFocus?.text ?? focusTask.text) : "",
  );
  const startKey = JSON.stringify(startConfig);
  // "Save it for later" goes to Todoist with the plan, else to Focusbox's own list. So it does with the
  // plan but without a key, which Rust looks up: only Rust knows it while the Today view is off.
  const parkLocal = !paidOpen;
  function keepParked(items: Parked[]) {
    const next = withParked(tasksNow.current, items);
    if (next) updateTasks(next);
  }
  // Saved from a line in the notes: the list may be out of sight, so it says where it went.
  const [parked, setParked] = useState<string | null>(null);
  useEffect(() => {
    if (!parked) return;
    const t = window.setTimeout(() => setParked(null), PARKED_MS);
    return () => window.clearTimeout(t);
  }, [parked]);
  useEffect(() => {
    if (!guardSupported || !loaded || !guardLists) return;
    void pushGuardConfig({
      ...buildGuardConfig({ ...guardPrefs, enabled: guardPrefs.enabled && !guardHeld }, guardTaskNow, guardTimer, guardLists, alwaysAllow, pausedUntil, startConfig),
      noReason: dot,
      parkLocal,
    });
  }, [guardSupported, loaded, parkLocal, guardPrefs, guardHeld, guardTaskNow?.text, guardTaskNow?.done, guardTimer, guardLists, alwaysAllow, pausedUntil, startKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!guardSupported) return;
    storeStartMemory(startMemory);
  }, [guardSupported, startMemory]);

  /** A change to what was added per task. Never before the saved ones are read: it would replace them. */
  function changeOverrides(change: (o: AllowOverrides) => AllowOverrides) {
    if (!guardLists) return;
    const overrides = change(guardLists.overrides);
    if (overrides === guardLists.overrides) return;
    setGuardLists({ ...guardLists, overrides });
    void saveAllowOverrides(overrides);
  }

  // Events from the nudge window (via Rust). Handlers read the latest state through a ref,
  // since the listeners are registered once.
  const guardEventsRef = useRef({
    onSwitch: () => {},
    onAllow: (_: { taskKey: string; app?: string | null; domain?: string | null }) => {},
    onPark: (_: Parked[]) => {},
    onStartFresh: (_: { id: number }) => {},
    onStartConfirm: () => {},
    onStartTimer: (_: { taskId: string | null }) => {},
    onStartResume: () => {},
    onStartMemory: (_: unknown) => {},
    onStartDay: () => {},
  });
  guardEventsRef.current = {
    onSwitch: () => {
      setSettingsOpen(false);
      // The new look picks the next task on its start screen, so the clock stops too.
      if (dot) timerRef.current?.clear();
      handleTimerReset();
    },
    onAllow: (e) => changeOverrides((o) => addOverride(o, e.taskKey, { app: e.app, domain: e.domain })),
    onPark: (waiting) => {
      // Before the list is read it looks empty, and a save would put that over the real one.
      if (!loaded) return;
      const keep = async (items: Parked[]) => {
        keepParked(items);
        return flushState();
      };
      takeParked(waiting, keep, guardParked).catch((err) => console.error("Focusbox: what was saved for later still waits", err));
    },
    // Rust wants fresh data before it shows the nudge. The answer is the next config push
    // (freshId changes), which goes out after the re-render and so carries the reloaded
    // data. A failed reload still answers: Rust shows the last data it has.
    onStartFresh: ({ id }) => {
      void (todayOn ? todayView.refreshIfStale() : Promise.resolve()).finally(() => setStartFreshId(id));
    },
    onStartConfirm: () => {
      if (todayView.three.state === "proposal") todayView.confirmThree();
    },
    onStartTimer: ({ taskId }) => {
      const plan = planStartTimer(timerStatus, taskId ?? null, [...todayView.three.three, ...(todayView.ranked ?? [])]);
      if (plan.kind === "none") return; // Rust's 5 s timeout brings the window forward
      if (dot) {
        // The same road as the round button, so the screen, the guard and the clock agree.
        if (timerStatus !== "focusing") dotStart.current?.(plan.kind === "task" ? plan.id : null, plan.kind === "task" ? plan.minutes : null);
        return;
      }
      if (plan.kind === "plain") {
        if (plan.reset) timerRef.current?.restart(null, true);
        else timerRef.current?.start();
        return;
      }
      if (plan.reset) {
        // A task with 0 minutes restarts at the current duration, as startTodayTask treats 0.
        const minutes = plan.minutes && plan.minutes > 0 ? plan.minutes : null;
        if (timerRef.current?.restart(minutes, false)) {
          todayView.setActiveId(plan.id);
          notesThree.jump(plan.id);
        }
      } else {
        startTodayTask(plan.minutes, plan.id);
      }
    },
    onStartResume: () => {
      timerRef.current?.start();
    },
    onStartMemory: (m) => setStartMemory(normalizeStartMemory(m)),
    onStartDay: () => {
      if (todayOn) void todayView.refreshIfStale();
    },
  };
  useEffect(() => {
    if (!guardSupported || !isTauri) return; // the preview build has the guard without its events
    let dead = false;
    const unlisteners: (() => void)[] = [];
    import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const subs = await Promise.all([
          listen("guard://switch", () => guardEventsRef.current.onSwitch()),
          listen<{ taskKey: string; app?: string | null; domain?: string | null }>("guard://allow", (ev) =>
            guardEventsRef.current.onAllow(ev.payload),
          ),
          listen<Parked>("guard://park", (ev) => guardEventsRef.current.onPark([ev.payload])),
          listen<{ id: number }>("guard://start-fresh", (ev) => guardEventsRef.current.onStartFresh(ev.payload)),
          listen("guard://start-confirm", () => guardEventsRef.current.onStartConfirm()),
          listen<{ taskId: string | null }>("guard://start-timer", (ev) => guardEventsRef.current.onStartTimer(ev.payload)),
          listen("guard://start-resume", () => guardEventsRef.current.onStartResume()),
          listen<StartMemory>("guard://start-memory", (ev) => guardEventsRef.current.onStartMemory(ev.payload)),
          listen("guard://start-day", () => guardEventsRef.current.onStartDay()),
        ]);
        if (dead) return subs.forEach((u) => u());
        unlisteners.push(...subs);
        setGuardHeard(true);
      })
      .catch((err) => console.error("Focusbox: focus guard events unavailable", err));
    return () => {
      dead = true;
      unlisteners.forEach((u) => u());
    };
  }, [guardSupported]);
  // What was saved for later while this window couldn't take it: it was loading, or the app quit.
  useEffect(() => {
    if (!guardHeard || !loaded) return;
    guardParked([]).then(
      (waiting) => guardEventsRef.current.onPark(waiting),
      (err) => console.error("Focusbox: couldn't ask what was saved for later", err),
    );
  }, [guardHeard, loaded]);

  // Calendar block "Now": only while the timer runs on the current Today task.
  const nowUntil =
    guardTimer === "running" && todayView.current && todayView.activeId === todayView.current.task.id
      ? timerEndsAt
      : null;

  // Cmd+R / Ctrl+R with the Today view on: load Todoist and the calendar again, instead
  // of reloading the window (which would drop a running timer).
  const reloadToday = todayView.reload;
  useEffect(() => {
    if (!todayOn) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        void reloadToday();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [todayOn, reloadToday]);

  /** Start on a task (Up next, or an Ask answer): set the timer to its length if it has one. A
   *  clock that is already running doesn't make the button do nothing (timerStart.ts). */
  function startTodayTask(minutes: number | null, taskId: string) {
    if (dot) return dotStart.current?.(taskId || null, minutes);
    const t = timerRef.current;
    if (!t) return;
    const onLine = !!focusTask && !focusTask.done;
    const plan = taskId ? planTaskStart(timerStatus, todayView.activeId, taskId, onLine) : "start";
    if (plan === "none") return;
    const length = minutes && minutes > 0 ? minutes : null;
    let started = true;
    if (plan === "switch") {
      if (onLine) updateNotes(clearFocused(notesNow.current)); // the clock leaves that line
      t.begin(length);
    } else if (plan === "restart") started = t.restart(length, false);
    else if (plan === "start") started = length ? t.startFor(length) : t.start();
    if (started && taskId) {
      todayView.setActiveId(taskId);
      notesThree.jump(taskId);
    }
  }

  // A finished task takes its clock with it. While Undo is possible the clock only holds.
  const heldFor = useRef<{ id: string; running: boolean } | null>(null);
  const pendingDoneId = todayView.pendingDone?.item.task.id ?? null;
  const closingKey = todayView.completingIds.join(",");
  useEffect(() => {
    if (dot) return; // the new look stops its own clock
    const what = clockAfterDone({
      timerStatus,
      activeId: todayView.activeId,
      pendingId: pendingDoneId,
      heldId: heldFor.current?.id ?? null,
      closingIds: closingKey.split(",").filter((id) => id && id !== pendingDoneId),
    });
    if (what === "hold" && pendingDoneId) {
      heldFor.current = { id: pendingDoneId, running: timerStatus === "focusing" };
      timerRef.current?.pause();
    } else if (what === "clear" || what === "resume") {
      const held = heldFor.current;
      heldFor.current = null;
      if (what === "resume") {
        if (held?.running) timerRef.current?.start(); // a clock you had paused yourself stays paused
      } else if (todayView.activeId === null || todayView.activeId === held?.id) timerRef.current?.clear();
    } else if (heldFor.current && todayView.activeId !== heldFor.current.id) {
      heldFor.current = null; // another task took the clock in the meantime
    }
  }, [dot, timerStatus, todayView.activeId, pendingDoneId, closingKey]);

  // ---- the new look: what its buttons do to the data ------------------------------------
  function blurNotes() {
    // Notes only takes changes from outside while it isn't being edited (see handleFocusDone).
    (document.activeElement as HTMLElement | null)?.blur();
  }
  function dotBegin(task: DotTask | null) {
    todayView.setActiveId(task?.source === "todoist" ? task.id : null);
    setOwnOnClock(task?.source === "typed" || task?.source === "own" ? task.title : null);
    if (task?.source === "todoist" && task.ranked) {
      // The calendar, Ask and the start reminder read today's first task: keep them in step.
      if (todayView.three.state === "proposal") todayView.swapRow(0, task.ranked);
      else todayView.makeCurrent(task.ranked);
    }
    // The focus mark in the notes goes with the task on the clock: the focus guard reads it, and a
    // mark left on another line would make it watch the wrong task.
    dotNotes((doc) => (task?.source === "line" ? focusPicked(doc, task.id) : clearFocused(doc)));
  }
  /** A change to the notes that isn't typing. */
  function dotNotes(change: (doc: NotesDoc) => NotesDoc) {
    const next = change(notesNow.current);
    if (next === notesNow.current) return;
    blurNotes();
    updateNotes(next);
  }
  /** The whole line of a list at this place, when it can be picked: open, and with words. A point
   *  under a line stands for that line. */
  function dotLineAt(pos: number): FoundLine | null {
    const doc = editorRef.current?.state.doc;
    if (!doc || pos < 0 || pos > doc.content.size) return null;
    const $at = doc.resolve(pos);
    const kinds = ["listItem", "taskItem"];
    for (let d = 1; d <= $at.depth + 1; d++) {
      const node = d <= $at.depth ? $at.node(d) : $at.nodeAfter;
      if (!node || !kinds.includes(node.type.name)) continue;
      const path = Array.from({ length: d }, (_, i) => $at.index(i)).join();
      const line = notesPlan.lines.find((l) => l.path.join() === path);
      let own = "";
      node.forEach((c) => {
        if (!kinds.includes(c.firstChild?.type.name ?? "")) own += c.textContent;
      });
      if (!line || line.done || norm(own) !== line.key) return null;
      return { pos: d <= $at.depth ? $at.before(d) : pos, id: (node.attrs.picked as string | null) ?? null };
    }
    return null;
  }
  function dotFindLine(line: Element | null): FoundLine | null {
    const editor = editorRef.current;
    if (!editor) return null;
    return dotLineAt(line ? editor.view.posAtDOM(line, 0) : editor.state.selection.from);
  }
  /** "Do this": the line gets an id, and is a task from then on. */
  function dotPickLine(pos: number): string | null {
    const line = dotLineAt(pos);
    if (!line) return null;
    if (line.id && pickedLines(notesNow.current).some((l) => l.id === line.id)) return line.id;
    const id = newTaskId();
    return editorRef.current!.commands.setPickedLineAt(line.pos, id) ? id : null;
  }
  function dotLeave() {
    todayView.setActiveId(null);
    setOwnOnClock(null);
    dotNotes(clearFocused);
  }
  function dotSetDone(task: DotTask, done: boolean) {
    if (task.source === "todoist" && task.ranked) {
      if (!done) return todayView.undoDone();
      // Its clock may have run for an hour: look first whether it is still the same open task.
      todayView.done(task.ranked, true);
      todayView.setActiveId(null);
    } else if (task.source === "line") {
      dotNotes((doc) => (done ? clearFocused(setPickedDone(doc, task.id, true)) : setPickedDone(doc, task.id, false)));
    } else if (task.source === "own") {
      updateTasks(visibleTasks(tasksNow.current).map((t) => (t.id === task.id ? { ...t, done } : t)));
    }
  }
  /** A new task: into Todoist for today, or Focusbox's own list. */
  async function dotAdd(text: string): Promise<Added> {
    if (ownList) {
      updateTasks([...visibleTasks(tasksNow.current), { id: newTaskId(), text, done: false }]);
      return { ok: true, note: "" };
    }
    const b = await getBridge();
    let added: { id: string; hasDue: boolean };
    try {
      added = await b.quickAddTask(text, newRequestId());
    } catch (e) {
      return { ok: false, note: `Not added yet. ${errorText(e, "Todoist")}. Press Enter to try again.` };
    }
    // From here on it exists. A date that fails must not look like a task that wasn't added.
    let dated = added.hasDue;
    for (let i = 0; i < 2 && !dated; i++) {
      dated = await b.updateTask(added.id, { dueString: "today" }, newRequestId()).then(
        () => true,
        () => false,
      );
    }
    await todayView.reload();
    return { ok: true, note: dated ? "Added to Todoist." : "Added to Todoist, but without a date, so it doesn't show here." };
  }

  /** Switching between the two versions. A Done that still waits for Undo goes out first. */
  async function restartForDesign() {
    await Promise.race([todayView.flushDone(), new Promise((r) => setTimeout(r, 4000))]);
    await restartApp();
  }

  // Every connect button asks first (GoogleAsk). Pressed again while the browser is waiting, it
  // opens the sign-in once more.
  function connectCalendar() {
    if (todayView.status?.google === "unavailable") return;
    if (calConnect === CONNECT_WAITING) void signInToGoogle();
    else setAskGoogle(true);
  }
  async function signInToGoogle() {
    setAskGoogle(false);
    const my = ++calConnectSeq.current;
    setCalConnect(CONNECT_WAITING);
    let after: string | null = null;
    try {
      const b = await getBridge();
      const r = await b.googleConnect();
      if (my !== calConnectSeq.current || r === "cancelled") return;
      if (r === "partial") after = CONNECT_BOXES;
      if (r === "ok" || r === "no_client") await todayView.refreshGoogle();
    } catch {
      /* the column keeps its Connect button */
    } finally {
      if (my === calConnectSeq.current) setCalConnect(after);
    }
  }
  function changeShowTasks(visible: boolean) {
    setShowTasks(visible);
    sync.notifySettingsChanged(Date.now());
  }
  function changeMenubarTimer(visible: boolean) {
    setMenubarTimer(visible);
    sync.notifySettingsChanged(Date.now());
  }
  function changeChime(enabled: boolean) {
    setChime(enabled);
    sync.notifySettingsChanged(Date.now());
  }
  function changeChimeSound(id: SoundId) {
    setChimeSound(id);
    sync.notifySettingsChanged(Date.now());
  }
  // Not synced (see autostart.ts): write to the OS and adopt whatever it ends up
  // with, so a failed registration doesn't leave the toggle showing a lie.
  function changeAutostart(enabled: boolean) {
    setAutostart(enabled); // optimistic — the write is fast but not instant
    void setAutostartEnabled(enabled).then(setAutostart);
  }

  // Timer tick/status -> tray display string (running "mm:ss" / paused frozen /
  // finished "0:00" / idle icon-only). Cheap to call every tick; setTrayTitle itself
  // no-ops on unchanged text and off-mac/web.
  const handleTimerTick = useCallback((remainingMs: number, status: string) => {
    const text = trayTitleFor(status, remainingMs);
    if (text !== trayTextRef.current) {
      trayTextRef.current = text;
      if (isTrayAvailable && menubarTimerRef.current) void setTrayTitle(text);
    }
    setTimerStatus(status);
    // End time of the running timer, kept steady between ticks (a new value only when it
    // really moved, e.g. after a pause or a restart) so the calendar block doesn't jitter.
    setTimerEndsAt((prev) => {
      if (status !== "focusing") return null;
      const end = Date.now() + remainingMs;
      return prev !== null && Math.abs(prev - end) < 2000 ? prev : end;
    });
  }, []);

  // Countdown hit zero: ring, if the user turned the sound on.
  function handleTimerFinish() {
    // The new look asks whether the task is finished, so it stays on the clock until then.
    if (!dot) todayView.setActiveId(null);
    if (chime) playChime(chimeSound);
  }

  // Install the downloaded update and start the new version, only on "Update and restart". On
  // Windows the installer closes the app, installs and starts the new version itself.
  async function restartToUpdate() {
    setUpdateBusy(true);
    setUpdateError(false);
    try {
      await restartToApply();
    } catch (e) {
      console.error("Focusbox: update install failed.", e);
      setUpdateBusy(false);
      setUpdateError(true);
    }
  }

  const ownTasks = useMemo(() => visibleTasks(tasks), [tasks]);
  // Column widths (draggable dividers). A hook, so it sits above the loading return.
  const columns = useColumnLayout((habitsEnabled && !mobileWeb && !demo) || todayOn, !mobileWeb);

  // A phone update must not discard a half-written note, a login or a pending save.
  useLayoutEffect(() => {
    if (isTauri || demo) return;
    return guardWebReload({
      ready: () => mobileWeb && loaded && sync.ready && sync.canAutoReload() && sync.status !== "syncing" && !settingsOpen &&
        !timerBusy(timerStatus) && !phoneDraft.text && !phoneModeUnsaved && !saveFailing &&
        !habitSaveIssue && !habitDelete.pendingIds.size && !notesDamaged,
      save: async () => (await Promise.all([flushState(), flushHabits()])).every(Boolean),
    });
  });

  if (notesDamaged) return <ErrorScreen notes />;
  if (!loaded || (mobileWeb && !demo && !sync.ready)) {
    return <div className="loading">Loading…</div>;
  }

  // The habits column: desktop/wide-browser layout only (CSS hides it below 1100px),
  // never on the phone view and never in the demo.
  const showHabits = habitsEnabled && !mobileWeb && !demo;
  // The left column holds the habits, or (Today view on) the Today | Habits switch.
  const showLeft = showHabits || todayOn;
  const habitTracker = (
    <HabitTracker
      wholeDay={dot}
      onToggleDay={toggleHabitDate}
      habits={habits}
      onChange={updateHabits}
      today={today}
      pendingIds={habitDelete.pendingIds}
      onRequestDelete={habitDelete.requestDelete}
    />
  );

  const todayColumn = (o: { onClose?: () => void; onFloat: () => void; onDock: () => void }) => (
    <TodayColumn
      today={todayView}
      habitsOn={showHabits}
      tasksOn={todayView.status?.todoist === true}
      tab={leftTab}
      onTab={setLeftTab}
      habits={habitTracker}
      tasks={
        <TasksTab
          blocked={todayView.completingIds}
          revision={todayView.loadedAt()}
          active={leftTab === "tasks"}
          onFloat={o.onFloat}
          onDock={o.onDock}
          now={todayView.now}
          onChanged={() => void todayView.reload()}
          topics={taskTopics && todayView.status?.claude === true}
        />
      }
      upNext={todayView.current}
      nowUntil={nowUntil}
      onConnectCalendar={connectCalendar}
      onICloud={openICloud}
      connectNote={calConnect}
      onClose={o.onClose}
    />
  );
  const crossedOffPrompt = crossedOff && (
    <CrossedOffPrompt
      title={crossedOff.task.title}
      onDone={() => {
        notesPlan.answered(crossedOff.key);
        todayView.done(crossedOff.task);
      }}
      onDismiss={() => notesPlan.answered(crossedOff.key)}
    />
  );
  // One line at a time. A plan that closed because the sign-in ran out is in the sync line already.
  const planGone = hasToday && !(sync.signInExpired && plan === "expired") ? planTurn.notice : null;
  const syncNotice = planGone ? (
    <PlanNotice
      why={planGone}
      todoist={todoist}
      onPlan={() => void openSettings("connections")}
      onAccount={() => void openSettings("account")}
      onPutAway={planTurn.putAway}
    />
  ) : (
    <SyncNotice expired={sync.signInExpired} onLogIn={() => openSettings("account")} />
  );
  const saveNotice = saveFailing || habitSaveIssue === "retry" ? (
    <UndoToast
      message="Your last changes aren't saved on this device"
      actionLabel="Try again"
      onAction={() => void Promise.all([flushState(), flushHabits()])}
      stays
      lifted={updatePopup}
    />
  ) : habitSaveIssue === "unreadable" ? (
    <div className="undo-toast undo-toast--stays" role="alert">
      Focusbox couldn’t read the habits on this device. Changes can’t be saved here.
    </div>
  ) : null;
  const notesPane = (
    <Notes
      doc={notesDoc}
      onChange={updateNotes}
      onEditorReady={(ed) => { editorRef.current = ed; }}
      onLineDragChange={dot ? undefined : setLineDragging}
      // In the new look this is "Do this", for the next task: never while the clock runs.
      onFocusLine={dot ? (pos) => dotTake.current?.(pos) : focusLineAt}
      canFocusLine={dot ? (pos) => timerStatus === "set timer" && !!dotLineAt(pos) : undefined}
      focusDone={!!focusTask?.done}
      onExternalApplied={notesThree.baseline}
      takeRef={takeNotes}
    />
  );

  return (
    <div
      className={
        mobileWeb ? "mobile-notes-app" : dot ? "dot-shell" : `app${showLeft ? " app--habits" : ""}`
      }
      style={mobileWeb || dot ? undefined : { gridTemplateColumns: columns.gridTemplateColumns }}
    >
      {dot && (
        <DotView
          timerRef={timerRef}
          startRef={dotStart}
          onTick={handleTimerTick}
          onTimeUp={handleTimerFinish}
          today={todayOn ? todayView : null}
          dayStyle={dayStyle}
          circle={circle}
          day={todayOn ? todayView.today : today}
          picked={dotPicked}
          own={ownList ? ownTasks : NO_TASKS}
          todoist={todoist}
          habits={showHabits ? habits : null}
          onHabits={updateHabits}
          goneHabits={habitDelete.pendingIds}
          whole={
            todayOn || showHabits
              ? {
                  calendar: todayOn ? { today: todayView, onConnect: connectCalendar, onICloud: openICloud, connectNote: calConnect } : null,
                  tasks:
                    todayOn && todayView.status?.todoist
                      ? (open) => (
                          <TasksTab
                            wholeDay
                            blocked={todayView.completingIds}
                            revision={todayView.loadedAt()}
                            active={open}
                            onFloat={() => {}}
                            onDock={() => {}}
                            now={todayView.now}
                            onChanged={() => void todayView.reload()}
                            topics={taskTopics && todayView.status?.claude === true}
                          />
                        )
                      : null,
                  habits: showHabits ? habitTracker : null,
                }
              : null
          }
          findLine={dotFindLine}
          pickLine={dotPickLine}
          unpickLine={(id) => dotNotes((doc) => unpick(doc, id))}
          adoptLines={(words) => {
            const { doc, ids } = adoptLines(notesNow.current, words, newTaskId);
            dotNotes(() => doc);
            return ids;
          }}
          takeRef={dotTake}
          notices={<>{syncNotice}<AutomationWarning enabled={guardOn} /></>}
          crossed={
            crossedOff && {
              task: crossedOff.task,
              done: () => {
                notesPlan.answered(crossedOff.key);
                // It may have been ticked elsewhere since: look first, or a repeating task closes twice.
                todayView.done(crossedOff.task, true);
              },
              no: () => notesPlan.answered(crossedOff.key),
            }
          }
          ask={
            todayOn && askOn
              ? (close) => (
                  <AskBar
                    onClosed={close}
                    today={todayView}
                    model={todayModel}
                    onStart={startTodayTask}
                    onOpenSettings={() => openSettings("connections")}
                    onChatting={setChatting}
                    onAddNotes={(lines) => (editorRef.current ? addLinesToNotes(editorRef.current, lines) : null)}
                  />
                )
              : null
          }
          onSettings={() => openSettings()}
          onConnections={() => openSettings("connections")}
          onICloud={openICloud}
          onConnectCalendar={connectCalendar}
          connectNote={calConnect}
          notes={notesPane}
          lifted={updatePopup}
          begin={dotBegin}
          finish={(t) => dotSetDone(t, true)}
          undo={(t) => dotSetDone(t, false)}
          leave={dotLeave}
          thought={(text) => {
            blurNotes();
            updateNotes(addThought(notesNow.current, text));
          }}
          guard={
            guardSupported && guardLists
              ? {
                  on: guardPrefs.enabled,
                  ask: !guardPrefs.enabled && guardOffer === null,
                  graceSecs: guardPrefs.graceSecs,
                  answer: answerGuardOffer,
                  allow: (apps) => {
                    if (!guardTaskNow) return;
                    const key = normalizeTaskKey(guardTaskNow.text);
                    changeOverrides((o) => apps.reduce((all, app) => addOverride(all, key, { app }), o));
                  },
                  hold: setGuardHeld,
                }
              : null
          }
          add={dotAdd}
        />
      )}
      {!dot && showLeft &&
        (todayOn ? (
          <section className={`app__habits app__today${leftDrawer.open ? " app__today--open" : ""}`} aria-label="Today">
            {todayColumn({
              onClose: leftDrawer.open ? leftDrawer.close : undefined,
              onFloat: () => { setLeftTab("today"); leftDrawer.close(); },
              onDock: () => {
                setLeftTab("tasks");
                if (!leftDrawer.open && window.innerWidth < 1100) leftDrawer.toggle();
              },
            })}
          </section>
        ) : (
          <section className="app__habits" aria-label="Habits">
            {habitTracker}
          </section>
        ))}
      {dot ? null : mobileWeb ? (
        <MobileNotesChecklist
          key={sync.email}
          tracker={habitsEnabled && !demo
            ? { habits, today, pendingIds: habitDelete.pendingIds, onToggle: toggleHabitDate }
            : undefined}
          draftCache={phoneDraft}
          settingsOpen={settingsOpen}
          saveNotice={saveNotice}
          doc={notesDoc}
          onChange={(expected, next) => {
            // Sync or another tab can replace the document before React paints the new rows.
            if (settingsOpen || expected !== notesNow.current) return false;
            updateNotes(next);
            return true;
          }}
          onOpenSettings={() => openSettings()}
          notice={<>
            {syncNotice}
            {settingsUnavailable && <p role="alert">Couldn’t open Settings. Finish any draft and try again.</p>}
          </>}
        />
      ) : (
      <>
      <aside
        className={`app__focus${todayOn ? " app__focus--today" : ""}${todayOn && (shortWindow || chatting) ? " app__focus--side" : ""}${
          todayOn && chatting ? " app__focus--chat" : ""
        }`}
      >
        <svg className="wordmark" viewBox="35 44 452 60" role="img" aria-label="Focusbox" fill="none">
          <title>Focusbox</title>
          <g transform="translate(16,20) scale(1.1)">
            <rect x="19" y="24.37" width="62" height="10.73" rx="5.37" fill="#E8920D" />
            <rect x="19" y="44.63" width="50.08" height="10.73" rx="5.37" fill="currentColor" />
            <rect x="19" y="64.90" width="35.77" height="10.73" rx="5.37" fill="currentColor" />
          </g>
          <text x="156" y="98" fontFamily="'Hanken Grotesk', sans-serif" fontWeight="700" fontSize="72" letterSpacing="-2.5" fill="currentColor">focusbox</text>
        </svg>
        <button
          className="iconbtn gear"
          aria-label="Settings"
          title="Settings"
          onClick={() => openSettings()}
        >
          <SettingsIcon size={19} />
        </button>
        {todayOn && (
          <button type="button" className="habits-pill today-pill" aria-expanded={leftDrawer.open}
            onClick={() => {
              if (!leftDrawer.open) setLeftTab("today"); // it says Today, so that's what opens
              leftDrawer.toggle();
            }}
          >
            Today
          </button>
        )}
        {showHabits && !todayOn && (
          <HabitsPill
            habits={habits}
            onChange={updateHabits}
            today={today}
            pendingIds={habitDelete.pendingIds}
          />
        )}
        <Timer
          onTimeUpReset={handleTimeUpReset}
          onReset={handleTimerReset}
          onTick={handleTimerTick}
          onFinish={handleTimerFinish}
          controlRef={timerRef}
          startLabel={todayOn ? "Start timer" : "Start"}
          startTitle={todayOn ? "Starts the timer without picking a task" : undefined}
        />
        {startPromptVisible && (
          <StartTimerPrompt
            onStart={() => timerRef.current?.start()}
            onDismiss={markPromptUsed}
          />
        )}
        {crossedOffPrompt}
        {syncNotice}
        <AutomationWarning enabled={guardOn} />
        {(lineDragging || focusTask) && (
          <div
            className={`focus-slot${lineDragging ? " focus-slot--target" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }}
            onDrop={handleFocusDrop}
          >
            {focusTask ? (
              <FocusCard task={focusTask} onDone={handleFocusDone} onDismiss={handleTimerReset} />
            ) : (
              <span className="focus-slot__hint">drop here to focus</span>
            )}
          </div>
        )}
        {/* With Todoist connected and the Today view on, the tasks come from there. */}
        {showTasks && ownList && <TaskList tasks={visibleTasks(tasks)} onChange={updateTasks} />}
        {/* Working on a line from the notes: Today's 3 waits until the timer stops or it's done. Without
            Todoist it only asks to connect it, which is no use over a list with tasks in it. */}
        {todayOn && !(showTasks && ownList && ownTasks.some((t) => !t.done)) && !(guardTimer === "running" && focusTask && !focusTask.done && !todayTaskOnTimer) && (
          <UpNextCard
            today={todayView}
            timerRunning={guardTimer === "running"}
            notesLeft={notesPlan.left}
            notesMode={notesMode}
            onStart={startTodayTask}
            onOpenSettings={() => openSettings("connections")}
          />
        )}
        {todayOn && askOn && (
          <AskBar
            today={todayView}
            model={todayModel}
            onStart={startTodayTask}
            onOpenSettings={() => openSettings("connections")}
            onChatting={setChatting}
            onAddNotes={(lines) => (editorRef.current ? addLinesToNotes(editorRef.current, lines) : null)}
          />
        )}
      </aside>
      <main className="app__notes">
        {notesPane}
      </main>
      <ColumnDividers layout={columns} />
      </>
      )}

      {settingsOpen && (
        <Settings
          key={settingsOpened}
          open={settingsOpen}
          mobileWeb={mobileWeb}
          onCheckUpdates={updatesSupported() && !demo ? checkUpdatesNow : undefined}
          onInstallUpdate={restartToUpdate}
          initialSection={settingsSection}
          onClose={() => setSettingsOpen(false)}
          themeMode={themeMode}
          onThemeChange={changeTheme}
          themeUnsaved={mobileWeb && phoneModeUnsaved}
          accent={accent}
          onAccentChange={changeAccent}
          zoom={zoomSupported() && !demo ? zoom : null}
          onZoomChange={changeZoom}
          showTasks={showTasks}
          todoistShown={todayOn && todoist}
          onShowTasksChange={changeShowTasks}
          habitsEnabled={habitsEnabled}
          onHabitsEnabledChange={changeHabitsEnabled}
          menubarTimer={menubarTimer}
          onMenubarTimerChange={changeMenubarTimer}
          chime={chime}
          onChimeChange={changeChime}
          chimeSound={chimeSound}
          onChimeSoundChange={changeChimeSound}
          remindStart={remindStart}
          onRemindStartChange={setRemindStart}
          autostart={autostart}
          onAutostartChange={changeAutostart}
          guardAvailable={guardSupported && !demo}
          guardPrefs={guardPrefs}
          onGuardPrefsChange={setGuardPrefs}
          onOpenGuardStats={() => setGuardStatsOpen(true)}
          guardPreviewTask={guardTaskNow && !guardTaskNow.done ? guardTaskNow.text : ""}
          guardExtras={{
            paidOpen,
            alwaysAllow,
            onAlwaysAllowChange: setAlwaysAllow,
            lists: guardLists ?? { overrides: {}, projects: [] },
            onOverridesChange: (next) => changeOverrides(() => next),
            onProjectsChange: (projects) => {
              if (!guardLists) return;
              setGuardLists({ ...guardLists, projects });
              storeGuardProjects(projects);
            },
            pausedUntil,
            onPause: (minutes) => setPausedUntil(pauseUntil(Date.now(), minutes)),
            onResume: () => setPausedUntil(0),
            startStopped: stoppedToday(startMemory, localDay(Date.now())),
            onStartResume: () => setStartMemory(resumeStart(startMemory)),
          }}
          sync={sync}
          onRestoreAside={restoreAside}
          demo={demo}
          classic={!dot}
          circle={circle}
          onCircleChange={(c) => {
            setCircle(c);
            storeCircle(c);
          }}
          design={
            mobileWeb || demo
              ? null
              : { timerBusy: timerStatus === "focusing" || timerStatus === "paused", onRestart: restartForDesign }
          }
          plan={plan}
          paidOpen={paidOpen}
          today={
            todayAvailable && !mobileWeb
              ? {
                  enabled: todayEnabled,
                  onEnabledChange: setTodayEnabled,
                  model: todayModel,
                  onModelChange: setTodayModel,
                  topicsOn: taskTopics,
                  onTopicsChange: changeTaskTopics,
                  notesMode,
                  classic: !dot,
                  onNotesModeChange: setNotesMode,
                  dayStyle,
                  onDayStyleChange: setDayStyle,
                  askOn,
                  onAskChange: setAskOn,
                  projectNames: () => [...new Set(eligible(todayView.tasks()).map((t) => t.project.trim()))].filter(Boolean).sort((a, b) => a.localeCompare(b)),
                  onFirstChange: () => void todayView.refresh(),
                  atICloud,
                  onConnectionsChanged: (kind) => {
                    if (!todayOn) return;
                    // A calendar account only needs the calendar; a Todoist or Claude key
                    // change is the one case besides opening the view and a changed task list that re-ranks.
                    void (kind === "google" || kind === "icloud" ? todayView.refreshGoogle() : todayView.refresh());
                  },
                }
              : null
          }
        />
      )}

      {guardStatsOpen && <GuardStats onClose={() => setGuardStatsOpen(false)} />}
      {askGoogle && <GoogleAsk onContinue={() => void signInToGoogle()} onCancel={() => setAskGoogle(false)} />}

      {newTaskPrompt && (
        <NewTaskGuard
          current={focusTask?.text ?? ""}
          next={newTaskPrompt.text}
          blockCompletely={guardPrefs.blockCompletely}
          onPark={async () => {
            // A copy goes to Todoist, or to Focusbox's own list; the line stays in the notes and the
            // focus stays put.
            const result = parkLocal ? "local" : await parkTask(newTaskPrompt.text);
            if (result === "local") {
              const id = newTaskId();
              keepParked([{ id, text: newTaskPrompt.text }]);
              setParked(id);
            }
            // Every outcome except "rejected" is parked (sent or kept for later), and the
            // top-of-screen toast says which, so the prompt just closes. A rejection keeps
            // it open with the reason.
            if (result !== "rejected") {
              void logNewTask("newtask_park", newTaskPrompt.text);
              setNewTaskPrompt(null);
            }
            return result;
          }}
          onSwitch={(reason) => {
            void logNewTask("newtask_switch", focusTask?.text ?? "", reason);
            const { pos } = newTaskPrompt;
            setNewTaskPrompt(null);
            applyFocusLineAt(pos);
          }}
          onCancel={() => setNewTaskPrompt(null)}
        />
      )}

      {!mobileWeb && saveNotice}

      {habitDelete.pending ? (
        <UndoToast
          message="Habit deleted"
          actionLabel="Undo"
          onAction={habitDelete.undo}
          lifted={updatePopup}
        />
      ) : parked ? (
        <UndoToast
          message="Saved in your tasks"
          actionLabel="Undo"
          onAction={() => {
            updateTasks(visibleTasks(tasksNow.current).filter((t) => t.id !== parked));
            setParked(null);
          }}
          lifted={updatePopup}
        />
      ) : (
        todayOn && !dot && todayView.pendingDone && (
          <UndoToast
            message="Task done"
            actionLabel="Undo"
            onAction={todayView.undoDone}
            lifted={updatePopup}
          />
        )
      )}

      {updatePopup && updateReady && (
        <UpdateBanner
          version={updateReady.version}
          busy={updateBusy}
          error={updateError}
          onRestart={restartToUpdate}
          onLater={() => setUpdateLater({ version: updateReady.version, at: Date.now() })}
        />
      )}
    </div>
  );
}
