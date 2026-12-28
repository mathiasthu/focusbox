import { useEffect, useRef, useState, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/store";
import { pulledOut, rememberOut, wasOut, windowSpot } from "../lib/taskPanel";
import { getStoredZoom } from "../lib/zoom";
import type { TaskList } from "../lib/todoistTasks";
import TasksTab from "./TasksTab";
import "./TasksPanel.css";
import { ExternalLinkIcon } from "./icons";

interface Props {
  revision: number;
  blocked: string[];
  active: boolean;
  onFloat(): void;
  onDock(): void;
  now: number;
  onChanged(): void;
  topics: boolean;
  wholeDay?: boolean;
}

// The Tasks tab of the left column, and its way out: the arrow, or pulling the header
// away, opens Tasks in a window of its own (there is no floating panel inside the app).
export default function TasksPanel({ active, onFloat, onDock, ...list }: Props) {
  const [detached, setDetached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const child = useRef<Window | null>(null);
  // The list as last shown, so switching to Today or Habits and back does not start from
  // "Loading tasks". It is also handed to the separate window, which sends its own back,
  // so neither side starts empty. Gone with this panel when Todoist is disconnected.
  const kept = useRef<TaskList | null>(null);
  const stopDrag = useRef<() => void>(() => {});
  const latest = useRef({ onDock, changed: list.onChanged });
  latest.current = { onDock, changed: list.onChanged };

  useEffect(() => {
    const closed = () => {
      child.current = null;
      setDetached(false);
      latest.current.onDock();
      latest.current.changed();
    };
    if (!isTauri) {
      const check = window.setInterval(() => { if (child.current?.closed) closed(); }, 350);
      const change = (e: MessageEvent) => {
        if (e.source === child.current && e.origin === location.origin && e.data === "tasks-changed") latest.current.changed();
      };
      window.addEventListener("message", change);
      return () => {
        clearInterval(check);
        window.removeEventListener("message", change);
        child.current?.close();
      };
    }
    let live = true;
    // Still open after a reload of this window, or out when the app last quit: then it
    // comes back where it was, without changing the left tab or taking the keyboard.
    void WebviewWindow.getByLabel("tasks").then(w => {
      if (!live) return;
      if (w) setDetached(true);
      else if (wasOut()) void popOut(undefined, true);
    });
    const listeners = [
      listen("tasks-window-closed", closed),
      listen("tasks-changed", () => latest.current.changed()),
      // Sent by the Tasks window when it is docked or closed on purpose. Quitting the app
      // also ends that window, but sends nothing, so the window comes back next time.
      listen("tasks-docked", () => rememberOut(false)),
    ];
    return () => {
      live = false;
      listeners.forEach(p => void p.then(stop => stop()));
    };
  }, []);

  useEffect(() => () => stopDrag.current(), []);
  useEffect(() => {
    if (!detached) return;
    const channel = new BroadcastChannel("focusbox-task-panel");
    const send = () => channel.postMessage({ blocked: list.blocked, revision: list.revision, topics: list.topics, list: kept.current });
    // The window says "ready" when it opens, and sends its list after each change.
    channel.onmessage = e => {
      if (e.data && typeof e.data === "object" && "list" in e.data) kept.current = e.data.list as TaskList | null;
      else send();
    };
    send();
    return () => channel.close();
  }, [detached, JSON.stringify(list.blocked), list.revision, list.topics]);

  // Pulling the header away opens the separate window where the pointer is. A click or a
  // small wiggle does nothing.
  function down(e: PointerEvent<HTMLElement>) {
    if (busy || !e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
    const { clientX, clientY, pointerId } = e;
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId || !pulledOut(event.clientX - clientX, event.clientY - clientY)) return;
      stop();
      void popOut(windowSpot(event.clientX, event.clientY, getStoredZoom()));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
    };
    stopDrag.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
  }
  async function popOut(at?: { x: number; y: number }, again = false) {
    setError(false);
    try {
      if (isTauri) {
        await invoke("open_tasks_window", again ? { quiet: true } : at ?? {});
        rememberOut(true);
      }
      else {
        const place = at ? `,left=${window.screenX + at.x},top=${window.screenY + window.outerHeight - window.innerHeight + at.y}` : "";
        child.current = window.open("?view=tasks", "focusbox-tasks", "popup,width=440,height=690" + place);
        if (!child.current) throw new Error();
      }
      setDetached(true);
      if (!again) onFloat();
    } catch { setError(true); }
  }
  function dock() {
    if (isTauri) void invoke("close_tasks_window").catch(() => setError(true));
    else child.current?.close();
  }
  if (!active) return null;
  const heading = (add?: React.ReactNode) => (
    <div className="tasks-bar" onPointerDown={down}>
      {!list.wholeDay && <svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true" fill="currentColor">
        {[4, 10].map(x => [3, 9, 15].map(y => <circle key={x*20+y} cx={x} cy={y} r="1.25" />))}
      </svg>}
      <h2>Tasks</h2>
      {add}
      <button className="iconbtn" disabled={busy} onClick={() => void popOut()} aria-label="Open Tasks in a separate window"
        title={busy ? "Finish editing before opening another window" : "Open Tasks in a separate window"}>
        <ExternalLinkIcon size={17} />
      </button>
    </div>
  );
  // The wrapper fills the column (TasksPanel.css), so a short list has no seam under it.
  return <div>
    {detached ? <div className="tasks-away">
      <p>Tasks is in a separate window.</p>
      <button className="btn btn--sm" onClick={dock}>Dock tasks</button>
      {error && <p role="alert">Close the Tasks window to dock it.</p>}
    </div> : <div className="tasks-host">
      {!list.wholeDay && heading()}
      {error && <p role="alert">Couldn’t open Tasks. Try again.</p>}
      <TasksTab {...list} dayHeader={list.wholeDay ? heading : undefined} onBusyChange={setBusy} kept={kept} />
    </div>}
  </div>;
}
