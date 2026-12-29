import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
    expect(html).toContain('aria-pressed="true">All</button>');
    expect(html).toContain('aria-pressed="false">Open</button>');
    expect(html).toContain('aria-pressed="false">Done</button>');
    expect(html).not.toContain("aria-haspopup");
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
