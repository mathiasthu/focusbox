import { useEffect, useMemo, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/store";
import { getTaskTopicsOn } from "../lib/taskTopics";
import { followAppearance } from "../lib/theme";
import type { TaskList } from "../lib/todoistTasks";
import TasksTab from "./TasksTab";
import "./TasksPanel.css";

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
  const [disabled, setDisabled] = useState(false);
  useEffect(() => {
    if (!isTauri) return;
    const off = listen("tasks-disabled", () => setDisabled(true));
    return () => { void off.then(stop => stop()); };
  }, []);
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
  if (disabled) {
    return <div className="tasks-away">
      <p>Tasks is disconnected. Reconnect in Focusbox to see your list.</p>
      <button className="btn btn--sm" onClick={() => void getCurrentWindow().close()}>Close</button>
    </div>;
  }
  function changed() {
    if (isTauri) void emitTo("main", "tasks-changed");
    else window.opener?.postMessage("tasks-changed", location.origin);
  }
  return <div className="tasks-host tasks-host--window">
    <div className="tasks-bar">
      <h2>Tasks</h2>
      <button className="btn btn--sm" disabled={busy} onClick={() => isTauri ? void getCurrentWindow().close() : window.close()}>Dock</button>
    </div>
    {warning && <p role="alert">Finish editing or cancel before closing Tasks.</p>}
    {started && <TasksTab now={now} {...snapshot} onChanged={changed} onBusyChange={setBusy} kept={kept} />}
  </div>;
}
