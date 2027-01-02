import { useEffect, useMemo, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/store";
import { getTaskTopicsOn } from "../lib/taskTopics";
import { followAppearance } from "../lib/theme";
import { planOpen, usePlan, type PlanState } from "../lib/plan";
import { usePlanGate } from "../hooks/usePlanGate";
import type { TaskList } from "../lib/todoistTasks";
import TasksTab from "./TasksTab";
import "./TasksPanel.css";

/** Why there are no tasks here, or null when there are. `off`: the main window says Todoist isn't
 *  connected, or the Today view is switched off. */
export function awayText(plan: PlanState, open: boolean, off: boolean): string | null {
  // The main window can be a moment earlier, and "disconnected" would be untrue.
  if (!open || (off && !planOpen(plan))) {
    return plan === "expired"
      ? "Focusbox couldn't check your plan for a while. Connect to the internet, or log in again in Settings, Account. Your tasks are still in Todoist."
      : "Todoist is part of the plan. Your tasks are still in Todoist. See Settings, Connections in Focusbox.";
  }
  return off ? "Tasks is disconnected. Reconnect in Focusbox to see your list." : null;
}

export default function TasksWindow() {
  // main.tsx applied the theme once before the first paint; this window stays open for
  // hours, so it has to follow macOS and the main window's setting after that too.
  useEffect(followAppearance, []);
  const [snapshot, setSnapshot] = useState({ blocked: [] as string[], revision: 0, topics: getTaskTopicsOn() });
  // The main window hands over the list it last showed, so this window opens with the
  // tasks already there instead of "Loading tasks"; the list still loads once behind it.
  // Every change here goes back the same way, so docking does not start empty either.
  const [started, setStarted] = useState(false);
  const box = useRef<TaskList | null>(null);
  const line = useRef<BroadcastChannel | null>(null);
  const kept = useMemo(() => ({
    get current() { return box.current; },
    set current(list: TaskList | null) {
      box.current = list;
      line.current?.postMessage({ list });
    },
  }), []);
  useEffect(() => {
    const channel = new BroadcastChannel("focusbox-task-panel");
    line.current = channel;
    let first = true;
    channel.onmessage = e => {
      const { list, ...rest } = e.data as { blocked: string[]; revision: number; topics: boolean; list?: TaskList | null };
      if (first) {
        first = false;
        box.current = list ?? null;
        setStarted(true);
      }
      setSnapshot(rest);
    };
    channel.postMessage("ready");
    // Without an answer (the main window is busy or gone) start anyway and load as before.
    const wait = setTimeout(() => setStarted(true), 300);
    return () => {
      clearTimeout(wait);
      line.current = null;
      channel.close();
    };
  }, []);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  // The main window says when its own list is gone and when it is back. The plan this window looks
  // up itself, so it follows also when that message is missed.
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (!isTauri) return;
    const both = [listen("tasks-disabled", () => setOff(true)), listen("tasks-enabled", () => setOff(false))];
    return () => both.forEach(p => void p.then(stop => stop()));
  }, []);
  const plan = usePlan();
  const latestBusy = useRef(false);
  latestBusy.current = busy;
  const open = usePlanGate(plan, { calm: () => !latestBusy.current });
  // Something half written stays on the screen until it is saved or cancelled.
  const why = awayText(plan, open, off);
  const disabled = why !== null && !busy;
  const [warning, setWarning] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  // Every way of closing this window on purpose (Dock here, "Dock tasks" in the main
  // window, the close button, Cmd+W) asks first. While something is being edited the
  // answer is no. Otherwise the main window is told it was docked, so it does not open
  // this window again at the next start; quitting the app never asks, so it does.
  const editing = useRef(false);
  editing.current = busy && !disabled;
  useEffect(() => { if (!busy || disabled) setWarning(false); }, [busy, disabled]);
  useEffect(() => {
    if (!isTauri) return;
    const off = getCurrentWindow().onCloseRequested(async e => {
      if (editing.current) {
        e.preventDefault();
        setWarning(true);
        return;
      }
      await emitTo("main", "tasks-docked").catch(() => {
        // The main window is gone: nothing left to tell.
      });
    });
    return () => { void off.then(stop => stop()); };
  }, []);
  const close = () => (isTauri ? void getCurrentWindow().close() : window.close());
  if (disabled) {
    return <div className="tasks-away">
      <p>{why}</p>
      <button className="btn btn--sm" onClick={close}>Close</button>
    </div>;
  }
  function changed() {
    if (isTauri) void emitTo("main", "tasks-changed");
    else window.opener?.postMessage("tasks-changed", location.origin);
  }
  return <div className="tasks-host tasks-host--window">
    <div className="tasks-bar">
      <h2>Tasks</h2>
      <button className="btn btn--sm" disabled={busy} onClick={close}>Dock</button>
    </div>
    {warning && <p role="alert">Finish editing or cancel before closing Tasks.</p>}
    {started && <TasksTab now={now} {...snapshot} onChanged={changed} onBusyChange={setBusy} kept={kept} />}
  </div>;
}
