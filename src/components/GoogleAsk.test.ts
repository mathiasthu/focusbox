import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GOOGLE_PRIVACY_URL, GoogleAskText } from "./GoogleAsk";

const read = (f: string) => readFileSync(join(__dirname, "..", "..", f), "utf8");

describe("what Focusbox asks Google for", () => {
  it("says what it reads, what it changes, who else gets it, and links to the privacy page", () => {
    const html = renderToStaticMarkup(createElement(GoogleAskText, { onContinue() {}, onCancel() {} }));
    for (const part of ["list of your calendars", "see and change events", "names, times, places, notes and guests", "only when you do that here", "Anthropic", "Continue to Google", "Not now", "Privacy policy"]) {
      expect(html.replace(/\s+/g, " ")).toContain(part);
    }
  });

  it("the app may open exactly that privacy address", () => {
    const cap = JSON.parse(read("src-tauri/capabilities/default.json")) as { permissions: (string | { identifier: string; allow: { url: string }[] })[] };
    const opener = cap.permissions.find((p) => typeof p === "object" && p.identifier === "opener:allow-open-url");
    expect(typeof opener === "object" && opener.allow.map((a) => a.url)).toContain(GOOGLE_PRIVACY_URL);
  });

  // Every way into the Google sign-in goes through the question, not past it.
  it("nothing starts the sign-in without asking", () => {
    const app = read("src/App.tsx");
    expect(app.match(/googleConnect\(\)/g)).toHaveLength(1);
    expect(app).toMatch(/async function signInToGoogle\(\) \{\s+setAskGoogle\(false\);/);
    expect(app).toMatch(/else setAskGoogle\(true\);/);
    const settings = read("src/components/TodaySettings.tsx");
    expect(settings.match(/googleConnect\(\)/g)).toHaveLength(1);
    expect(settings).toMatch(/waiting \? void connect\(\) : setAsking\(true\)/);
  });

  it("the Mac's own permission question names the browser tabs and nothing that is gone", () => {
    const plist = read("src-tauri/Info.plist");
    expect(plist).toContain("addresses of your browser tabs");
    expect(plist).not.toMatch(/spotify/i);
    expect(plist).toContain("whether you are in a call"); // meeting_tab_open in focusguard.rs
  });

  // The event editor is a dialog in the browser's top layer: anything less opens behind it.
  it("comes on top of the event editor, and a press in it closes nothing underneath", () => {
    expect(read("src/components/GoogleAsk.tsx")).toMatch(/<dialog[\s\S]*google-dialog/);
    expect(read("src/components/GoogleAsk.tsx")).toContain("dialog.current?.showModal()");
    for (const f of ["src/components/EventCard.tsx", "src/hooks/useLeftDrawer.ts", "src/components/dot/DotView.tsx"]) expect(read(f), f).toContain(".google-dialog");
  });
});
