import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/store";
import { fitPanel } from "../lib/taskPanel";
import type { TaskList } from "../lib/todoistTasks";
import TasksTab from "./TasksTab";
import "./TasksPanel.css";

interface Props {
  revision: number;
  blocked: string[];
  active: boolean;
  onFloat(): void;
  onDock(): void;
  now: number;
  onChanged(): void;
  topics: boolean;
}

export default function TasksPanel({ active, onFloat, onDock, ...list }: Props) {
  const slot = useRef<HTMLDivElement>(null);
  // Keep one portal target throughout a drag so a draft, undo or pending write survives docking.
  const [host] = useState(() => document.createElement("div"));
  const [floating, setFloating] = useState(false);
  const [detached, setDetached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const child = useRef<Window | null>(null);
  // The list as last shown, so switching to Today or Habits and back does not start from
  // "Loading tasks". Gone with this panel when Todoist is disconnected.
  const kept = useRef<TaskList | null>(null);
  const stopDrag = useRef<() => void>(() => {});
  const latest = useRef({ onDock, changed: list.onChanged });
  latest.current = { onDock, changed: list.onChanged };

  useLayoutEffect(() => {
    host.className = floating ? "tasks-host tasks-host--floating" : "tasks-host";
    (floating ? document.body : slot.current)?.append(host);
    if (!floating) host.style.cssText = "";
    const resize = () => place(host.offsetLeft, host.offsetTop);
    if (floating) window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      host.remove();
    };
  }, [host, floating]);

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
    void WebviewWindow.getByLabel("tasks").then(w => { if (live && w) setDetached(true); });
    const listeners = [listen("tasks-window-closed", closed), listen("tasks-changed", () => latest.current.changed())];
    return () => {
      live = false;
      listeners.forEach(p => void p.then(stop => stop()));
    };
  }, []);

  useEffect(() => () => stopDrag.current(), []);
  useEffect(() => {
    if (!detached) return;
    const channel = new BroadcastChannel("focusbox-task-panel");
    const send = () => channel.postMessage({ blocked: list.blocked, revision: list.revision, topics: list.topics });
    channel.onmessage = send;
    send();
    return () => channel.close();
  }, [detached, JSON.stringify(list.blocked), list.revision, list.topics]);


  function place(x: number, y: number) {
    const { left, top } = fitPanel(x, y, innerWidth, innerHeight, Math.min(420, innerWidth), Math.min(680, innerHeight - 16));
    host.style.left = left + "px";
    host.style.top = top + "px";
  }
  function down(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const { clientX, clientY, pointerId } = e;
    let moving = floating;
    // Reparenting the panel releases pointer capture on its header. Capture on
    // the stable document body instead, including when crossing the old bounds.
    document.body.setPointerCapture(pointerId);
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      const dx = event.clientX - clientX, dy = event.clientY - clientY;
      if (!moving && Math.hypot(dx, dy) < 5) return;
      if (!moving) {
        moving = true;
        setFloating(true);
        onFloat();
      }
      place(rect.left + dx, rect.top + dy);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("blur", stop);
      document.body.removeEventListener("lostpointercapture", stop);
      if (document.body.hasPointerCapture(pointerId)) document.body.releasePointerCapture(pointerId);
    };
    stopDrag.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("blur", stop);
    document.body.addEventListener("lostpointercapture", stop);
  }
  async function popOut() {
    setError(false);
    try {
      if (isTauri) await invoke("open_tasks_window");
      else {
        child.current = window.open("?view=tasks", "focusbox-tasks", "popup,width=440,height=690");
        if (!child.current) throw new Error();
      }
      setFloating(false);
      setDetached(true);
      // The separate window loads and changes its own list; this copy would be out of date.
      kept.current = null;
      onFloat();
    } catch { setError(true); }
  }
  function dock() {
    if (detached) {
      if (isTauri) void invoke("close_tasks_window").catch(() => setError(true));
      else child.current?.close();
    } else {
      setFloating(false);
      onDock();
    }
  }
  return <>
    <div ref={slot} hidden={!active} />
    {active && (detached || floating) && <div className="tasks-away">
      <p>Tasks is {detached ? "in a separate window" : "floating"}.</p>
      <button className="btn btn--sm" onClick={dock}>Dock tasks</button>
      {error && <p role="alert">Close the Tasks window to dock it.</p>}
    </div>}
    {!detached && (active || floating) && createPortal(<>
      <div className="tasks-bar" onPointerDown={down}>
        <svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true" fill="currentColor">
          {[4, 10].map(x => [3, 9, 15].map(y => <circle key={x*20+y} cx={x} cy={y} r="1.25" />))}
        </svg>
        <h2>Tasks</h2>
        {floating && <button className="btn btn--sm" onClick={dock}>Dock</button>}
        <button className="iconbtn" disabled={busy} onClick={popOut} aria-label="Open Tasks in a separate window"
          title={busy ? "Finish editing before opening another window" : "Open Tasks in a separate window"}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 4h6v6M20 4l-9 9M10 5H5v14h14v-5" />
          </svg>
        </button>
      </div>
      {error && <p role="alert">Couldn’t open Tasks. Try again.</p>}
      <TasksTab {...list} onBusyChange={setBusy} kept={kept} />
    </>, host)}
  </>;
}
