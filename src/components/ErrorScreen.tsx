// What shows when the app itself can't: an error while drawing used to leave an empty window,
// at every start when the notes were the cause, with no way out.
//
// Kept apart from the rest on purpose. No other component, no icon, no class from styles.css:
// whatever broke the app must not be able to break this screen as well. The colours are the
// app's own light and dark ones, written out.
import { Component, useState, type CSSProperties, type ReactNode } from "react";
import { setNotesAside } from "../lib/store";

const LIGHT = { bg: "#efe9dd", ink: "#2a2520", soft: "#6b6256", line: "#c8bca6", accent: "#a3491f", onAccent: "#fdf7ef", danger: "#b3261e" };
const DARK = { bg: "#1a1714", ink: "#ece4d6", soft: "#b3a796", line: "#443c33", accent: "#e08a52", onAccent: "#1a120c", danger: "#f09a8c" };

function isDark(): boolean {
  // The app sets this before anything is drawn; the system decides when it didn't get that far.
  const set = document.documentElement.dataset.theme;
  return set ? set === "dark" : !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

/** `notes`: the stored notes are known to be the cause. */
export default function ErrorScreen({ notes = false }: { notes?: boolean }) {
  const [failed, setFailed] = useState(false);
  const c = isDark() ? DARK : LIGHT;
  const button: CSSProperties = {
    font: "inherit",
    fontSize: 14,
    fontWeight: 600,
    padding: "9px 22px",
    borderRadius: 999,
    border: `1px solid ${c.line}`,
    background: "transparent",
    color: c.ink,
    cursor: "pointer",
  };

  async function aside() {
    setFailed(false);
    try {
      await setNotesAside();
      window.location.reload();
    } catch (e) {
      console.error("Focusbox: couldn't set the notes aside.", e);
      setFailed(true);
    }
  }

  return (
    <div
      role="alert"
      style={{
        position: "fixed",
        inset: 0,
        overflow: "auto",
        display: "flex",
        background: c.bg,
        color: c.ink,
        fontFamily: '"Hanken Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        fontSize: 15,
        lineHeight: 1.55,
      }}
    >
      <div style={{ margin: "auto", maxWidth: 460, padding: 32 }}>
        <h1 style={{ margin: "0 0 10px", fontSize: 24, lineHeight: 1.25, fontWeight: 600 }}>
          {notes ? "Your notes can't be opened" : "Focusbox ran into a problem"}
        </h1>
        <p style={{ margin: "0 0 22px" }}>
          {notes
            ? "Something in them is damaged. They are still on this device, and nothing was deleted."
            : "Your notes and tasks are still on this device."}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <button
            type="button"
            style={{ ...button, background: c.accent, borderColor: c.accent, color: c.onAccent }}
            onClick={() => window.location.reload()}
          >
            Try again
          </button>
          <button type="button" style={button} onClick={() => void aside()}>
            Set the notes aside and start
          </button>
        </div>
        <p style={{ margin: "18px 0 0", fontSize: 13, color: c.soft }}>
          {notes ? "" : "Trying again didn't help? Then the notes may be the cause. "}
          Setting them aside starts Focusbox with an empty page. The notes stay stored on this device: you find them in
          Settings, under General. If you use sync, the ones in your account load again.
        </p>
        {failed && (
          <p style={{ margin: "14px 0 0", fontSize: 14, color: c.danger }}>
            That didn't work. Nothing was changed. Try again.
          </p>
        )}
      </div>
    </div>
  );
}

/** Around the main window: an error while drawing it brings up the screen above. */
export class Rescue extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <ErrorScreen /> : this.props.children;
  }
}
