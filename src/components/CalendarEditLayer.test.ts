import "../lib/testDomShim";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { layoutEvents, type CalEvent } from "../lib/todayCalendar";
import CalendarEditLayer from "./CalendarEditLayer";

const at = (hour: number, minute = 0) => new Date(2026, 5, 12, hour, minute).toISOString();
const event: CalEvent = {
  id: "meeting", calendarId: "primary", calendar: 0, title: "Team meeting",
  start: at(9), end: at(10), allDay: false, canEdit: true, canMove: true, etag: '"1"',
};

function show(changes: Partial<CalEvent> = {}, accountCanEdit = true) {
  const events = [{ ...event, ...changes }];
  const now = Date.parse(at(12));
  return renderToStaticMarkup(createElement(CalendarEditLayer, {
    events, now, canEdit: () => accountCanEdit, target: () => ({ calendarId: "primary", source: "google" as const }), placed: layoutEvents(events, now),
    k: 1, suggestion: null, connectNote: null,
    onCardChange() {}, onReconnect() {}, applyEvent() {}, async refresh() {},
  }));
}

describe("event resize handles", () => {
  it("offers both edges and a keyboard-accessible editor, even on a short appointment", () => {
    for (const end of [at(9, 15), at(10)]) {
      const html = show({ end });
      expect(html).toContain("today-cal__edge--start");
      expect(html).toContain("today-cal__edge--end");
      expect(html).toContain('aria-haspopup="dialog"');
    }
  });

  it("offers only an edge that is actually visible on the selected day", () => {
    const early = show({ start: at(7) });
    expect(early).not.toContain("today-cal__edge--start");
    expect(early).toContain("today-cal__edge--end");
    const late = show({ end: at(23) });
    expect(late).toContain("today-cal__edge--start");
    expect(late).not.toContain("today-cal__edge--end");
  });

  it("never advertises a resize the calendar cannot save", () => {
    for (const html of [
      show({ canEdit: false }), show({ canMove: false }), show({ etag: undefined }), show({}, false),
    ]) {
      expect(html).not.toContain("today-cal__edge");
      expect(html).toContain("Team meeting");
    }
  });
});
