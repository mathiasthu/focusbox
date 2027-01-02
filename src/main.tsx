import React, { type ComponentType } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { applyTheme, getPhoneMode, getStoredMode, usesPhoneTheme } from "./lib/theme";
import { applyAccent, getStoredAccent } from "./lib/accent";
import { applyZoom, getStoredZoom, ZOOM_DEFAULT } from "./lib/zoom";
import { installScrollbarFade } from "./lib/scrollbars";
import { installTextSelection } from "./lib/textSelection";
import { startWebUpdates } from "./lib/webUpdates";
import { takeBillingReturn } from "./lib/billingReturn";
import { Rescue } from "./components/ErrorScreen";

// Apply the saved theme + accent before first paint to avoid a flash.
applyTheme(usesPhoneTheme() ? getPhoneMode() : getStoredMode());
applyAccent(getStoredAccent());

// The focus guard's full-screen nudge is a second window onto the same bundle
// (src-tauri/src/focusguard.rs opens it at index.html?view=nudge).
// The park confirmation toast is a third (src-tauri/src/toast.rs, index.html?view=toast).
const view = "__TAURI_INTERNALS__" in window || import.meta.env.MODE === "mock" ? new URLSearchParams(window.location.search).get("view") : null;
const isNudge = view === "nudge";
const isToast = view === "toast";
if (isNudge) document.documentElement.classList.add("nudge-root");
if (isToast) document.documentElement.classList.add("toast-root");
installScrollbarFade();
installTextSelection();

// Text fields match :focus-visible even on click. Keep the keyboard ring when
// tabbing or activating an edit button, without bringing it back while typing.
if (!isNudge && !isToast) {
  const root = document.documentElement;
  document.addEventListener("pointerdown", () => root.setAttribute("data-pointer-focus", ""), true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Tab" || !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
      root.removeAttribute("data-pointer-focus");
    }
  }, true);
}

// The main window starts at the saved interface zoom (Settings > General > Zoom).
if (!isNudge && !isToast && getStoredZoom() !== ZOOM_DEFAULT) void applyZoom(getStoredZoom());

// Each window loads only its own code: the nudge and the toast don't pull in the notes
// editor, calendar and the rest of the main app, so they open faster and use less memory.
// One import() per window: a single import() with a condition inside gets all three
// windows' files preloaded together, which undoes the split. Rendered once loaded, not
// through React.lazy + Suspense, which React 19 holds back for up to ~0.8 s.
// One loader per window, picked by key: written as a condition, the build folds the three
// import()s into a single preload of every window's files.
const loaders: Record<"tasks" | "nudge" | "toast" | "app", () => Promise<{ default: ComponentType }>> = {
  tasks: () => import("./components/TasksWindow"),
  nudge: () => import("./components/Nudge"),
  toast: () => import("./components/Toast"),
  app: () => import("./App"),
};

// Back from the payment page. Before the app starts, because that looks for the payment then.
const back = view === null ? takeBillingReturn() : null;
if (back) void import("./components/BillingReturn").then(({ showBillingReturn }) => showBillingReturn(back));

// Start before any lazy chunk can fail. The native desktop has its own updater.
if (import.meta.env.PROD && !("__TAURI_INTERNALS__" in window) && "serviceWorker" in navigator) {
  startWebUpdates();
}

void loaders[view === "tasks" ? "tasks" : isNudge ? "nudge" : isToast ? "toast" : "app"]().then(({ default: Root }) => {
  // An error in the main window shows the recovery screen. The small windows just stay empty:
  // a full screen of text would be worse there than no reminder.
  const Guard = view === null ? Rescue : React.Fragment;
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Guard>
        <Root />
      </Guard>
    </React.StrictMode>,
  );
});
