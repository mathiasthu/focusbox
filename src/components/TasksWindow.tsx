import { useEffect, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/store";
import { getTaskTopicsOn } from "../lib/taskTopics";
import { followAppearance } from "../lib/theme";
import TasksTab from "./TasksTab";
import "./TasksPanel.css";

export default function TasksWindow() {
  // main.tsx applied the theme once before the first paint; this window stays open for
  // hours, so it has to follow macOS and the main window's setting after that too.
  useEffect(followAppearance, []);
  const [snapshot, setSnapshot] = useState({ blocked: [] as string[], revision: 0, topics: getTaskTopicsOn() });
  useEffect(() => {
    const channel = new BroadcastChannel("focusbox-task-panel");
    channel.onmessage = e => setSnapshot(e.data);
    channel.postMessage("ready");
    return () => channel.close();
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
  useEffect(() => {
    if (!busy || disabled) { setWarning(false); return; }
    if (!isTauri) return;
    const off = getCurrentWindow().onCloseRequested(e => {
      e.preventDefault();
      setWarning(true);
    });
    return () => { void off.then(stop => stop()); };
  }, [busy, disabled]);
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
    <TasksTab now={now} {...snapshot} onChanged={changed} onBusyChange={setBusy} />
  </div>;
}
