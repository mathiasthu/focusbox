import { describe, expect, it } from "vitest";
import { forgetCrossed, matchTask, ownLinesLeft, planLines, readMemory, startDay, trackCrossed } from "./notesPlan";
import type { NotesDoc } from "./store";

const H = "Wednesday 16 December";
const DAY = "2026-12-16";
const text = (t: string, struck = false) => ({ type: "text", text: t, ...(struck ? { marks: [{ type: "strike" }] } : {}) });
const item = (t: string, struck = false, ...nested: object[]) => ({ type: "listItem", content: [{ type: "paragraph", content: [text(t, struck)] }, ...nested] });
const list = (...items: object[]) => ({ type: "bulletList", content: items });
const heading = (t: string) => ({ type: "heading", attrs: { level: 2 }, content: [text(t)] });
const doc = (...content: object[]) => ({ type: "doc", content }) as unknown as NotesDoc;
const lines = (...content: object[]) => planLines(doc(...content), H);
const step = { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [text("a step")] }] }] };

describe("own list", () => {
  const empty = startDay(DAY, []);

  it("counts what is left of the lines added today", () => {
    expect(ownLinesLeft(lines(list(item("Pay wedding depoist", true), item("Balance funds"), item("Apply bali visa"))), empty)).toBe(2);
  });

  it("leaves old lines out, and one line is no list", () => {
    const before = lines(list(item("Wifi: 1234"), item("Books")));
    const memory = startDay(DAY, before);
    expect(ownLinesLeft(before, memory)).toBe(0);
    expect(ownLinesLeft(lines(list(item("Wifi: 1234"), item("Books"), item("Gym"))), memory)).toBe(0);
    expect(ownLinesLeft(lines(list(item("Wifi: 1234"), item("Books"), item("Gym"), item("Call Sam"))), memory)).toBe(2);
  });

  it("is 0 when all of it is crossed off, or before the day's memory exists", () => {
    const l = lines(list(item("A", true), item("B", true)));
    expect(ownLinesLeft(l, empty)).toBe(0);
    expect(ownLinesLeft(lines(list(item("A"), item("B"))), null)).toBe(0);
  });

  it("doesn't count the list the app wrote, nor steps; a list below it does count", () => {
    const app = [heading(H), list(item("Reply to the accountant", false, step), item("Send the slides"))];
    expect(ownLinesLeft(lines(...app), empty)).toBe(0);
    const own = { type: "paragraph" };
    expect(ownLinesLeft(lines(...app, own, list(item("Gym"), item("Balance funds"))), empty)).toBe(2);
  });

  it("reads a stored memory for today only", () => {
    expect(readMemory({ day: DAY, old: ["a"], crossed: [] }, DAY)).toEqual({ day: DAY, old: ["a"], crossed: [] });
    for (const bad of [null, "x", { day: "2026-12-15", old: [], crossed: [] }, { day: DAY, old: [1], crossed: [] }]) expect(readMemory(bad, DAY)).toBeNull();
  });
});

describe("crossed off", () => {
  const open = lines(list(item("Gym"), item("Balance funds")));
  const crossed = lines(list(item("Gym", true), item("Balance funds")));

  it("notices a line going from open to done, and back", () => {
    const m = trackCrossed(startDay(DAY, []), open, crossed);
    expect(m.crossed).toEqual(["gym"]);
    expect(trackCrossed(m, crossed, crossed)).toBe(m);
    expect(trackCrossed(m, crossed, open).crossed).toEqual([]);
    expect(forgetCrossed(m, "gym").crossed).toEqual([]);
  });

  it("ignores lines that show up already done, and a done line being edited", () => {
    const m = startDay(DAY, []);
    expect(trackCrossed(m, [], crossed)).toBe(m);
    expect(trackCrossed(m, crossed, lines(list(item("Gym x", true), item("Balance funds"))))).toBe(m);
  });

  it("drops a crossed line that was deleted", () => {
    const m = trackCrossed(startDay(DAY, []), open, crossed);
    expect(trackCrossed(m, crossed, lines(list(item("Balance funds")))).crossed).toEqual([]);
  });
});

describe("matchTask", () => {
  const tasks = ["Pay wedding deposit", "Apply bali visa", "Call Sam", "Call Pam", "Invoice 12", "Gym", "Go over residency/taxes and banking"];
  const match = (t: string) => matchTask(t, tasks, (x) => [x]);

  it("finds the task behind typos, case, accents and a word or two more", () => {
    expect(match("Pay wedding depoistX")).toBe("Pay wedding deposit");
    expect(match("pay weding deposit!")).toBe("Pay wedding deposit");
    expect(match("Pay wedding deposit by bank")).toBe("Pay wedding deposit");
    expect(match("Apply Bali visá")).toBe("Apply bali visa");
    expect(match("go over residency / taxes and banking")).toBe("Go over residency/taxes and banking");
    expect(match("Call Sam")).toBe("Call Sam");
  });

  it("doesn't mix up short names, numbers or other things", () => {
    for (const t of ["Balance funds", "Call Tam", "Invoice 13", "Gym bag for Sam", "Pay deposit", "wedding", ""]) expect(match(t)).toBeNull();
  });

  it("gives up when two tasks fit equally well", () => {
    expect(matchTask("Pay rent", ["a", "b"], () => ["Pay rent"])).toBeNull();
  });
});
