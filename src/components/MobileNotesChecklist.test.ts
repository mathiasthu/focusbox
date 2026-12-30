import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deleteHabit, newHabit, toggleDay } from "../lib/habits";
import MobileNotesChecklist from "./MobileNotesChecklist";
import { appendNoteItem } from "../lib/mobileNotes";

describe("phone Notes", () => {
  it("offers search, settings, quick entry and status filters on one note", () => {
    const html = renderToStaticMarkup(createElement(MobileNotesChecklist, {
      doc: appendNoteItem(null, "<b>Pick up prints</b>"),
      onChange: () => true,
      onOpenSettings() {},
      settingsOpen: false,
      draftCache: { text: "" },
      notice: createElement("p", null, "Sync has stopped"),
    }));
    expect(html).toContain(">Notes</h1>");
    expect(html).toContain("Sync has stopped");
    expect(html).toContain("&lt;b&gt;Pick up prints&lt;/b&gt;");
    expect(html).toContain('aria-checked="false"');
    for (const label of ["Settings", "Find an item", "New item"]) {
      expect(html).toContain('aria-label="' + label + '"');
    }
    const group = html.split('aria-label="Show items"')[1].split("</div>")[0];
    const buttons = [...group.matchAll(/<button [^>]*aria-pressed="(true|false)"[^>]*><svg [^>]*aria-hidden="true"[^>]*>.*?<\/svg><span>(\w+)<\/span><\/button>/g)];
    expect(buttons.map(([, pressed, name]) => [name, pressed])).toEqual([
      ["All", "true"], ["Open", "false"], ["Done", "false"],
    ]);
    expect(html).not.toContain("aria-haspopup");
  });

  it("shows today's live habits in desktop order, excluding pending and deleted ones", () => {
    const today = "2026-12-29";
    const first = toggleDay(newHabit("Walk", 0, 1), today, 2);
    const second = newHabit("Stretch", 1, 1);
    const pending = newHabit("Pending", 2, 1);
    const gone = deleteHabit(newHabit("Deleted", 3, 1), 4);
    const render = (habits: typeof first[]) => renderToStaticMarkup(createElement(MobileNotesChecklist, {
      doc: appendNoteItem(null, "Print tickets"),
      onChange: () => true,
      onOpenSettings() {},
      settingsOpen: false,
      draftCache: { text: "" },
      tracker: { today, habits, pendingIds: new Set([pending.id]), onToggle() {} },
    }));
    const html = render([second, gone, pending, first]);
    expect(html).toContain("1 of 2 today");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-pressed="true"');
    expect(html.indexOf("Walk")).toBeLessThan(html.indexOf("Stretch"));
    expect(html.indexOf("Stretch")).toBeLessThan(html.indexOf("Print tickets"));
    expect(html).not.toMatch(/Pending|Deleted/);
    expect(render([gone, pending])).not.toContain("Habits");
  });

  it("keeps an unsaved draft and the retry action visible when the phone view returns", () => {
    const html = renderToStaticMarkup(createElement(MobileNotesChecklist, {
      doc: null,
      onChange: () => true,
      onOpenSettings() {},
      settingsOpen: true,
      draftCache: { text: "Book a table" },
      saveNotice: createElement("button", null, "Try again"),
    }));
    expect(html).toContain("Try again");
    expect(html).toContain("Book a table</textarea>");
    expect(html).toContain('aria-label="Add item"');
    expect(html).toContain("inert");
    expect(html).toContain("No list items in Notes yet.");
  });
});
