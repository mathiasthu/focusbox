// The Today view opening on a later day than it was last on, in the real React: the day the new look
// gets must be today's from the first render, or it puts away what was finished (useDotDay.ts).
import "../lib/testDomShim";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { dayKey } from "../lib/habits";
import { useDotDay } from "./useDotDay";
import { useToday } from "./useToday";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) =>
    command === "today_status" ? { todoist: true, claude: false, google: "disconnected", googleEmail: null } : [],
  ),
}));

/** Just enough of a page for React to draw nothing in. */
function emptyPage(): HTMLElement {
  const page = { addEventListener() {}, removeEventListener() {}, activeElement: null, defaultView: { HTMLIFrameElement: class {} } };
  return { nodeType: 1, nodeName: "DIV", tagName: "DIV", ownerDocument: page, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement;
}

let update: ReturnType<typeof useDotDay>[1];
function DotView({ day }: { day: string }) {
  update = useDotDay(day)[1];
  return null;
}
/** As App does it: the day comes from the Today view while that is on. */
function App({ on }: { on: boolean }) {
  const today = useToday(on, "sonnet");
  return createElement(DotView, { day: on ? today.today : dayKey(new Date()) });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 22, 0) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps what was finished today when it opens on a later day, and loads once", async () => {
  const root = createRoot(emptyPage());
  const show = (on: boolean) => act(async () => root.render(createElement(App, { on })));
  await show(false);
  vi.setSystemTime(new Date(2027, 0, 3, 9, 0));
  await show(false);
  await act(async () =>
    update((d) => ({ ...d, order: ["x:walk"], did: [{ key: "x:walk", title: "Walk", at: Date.now(), minutes: 25, half: false }] })),
  );
  await show(true);
  expect(JSON.parse(localStorage.getItem("focusbox-dot-day")!)).toMatchObject({ day: "2027-01-03", order: ["x:walk"], did: [{ title: "Walk" }] });
  const asked = vi.mocked(invoke).mock.calls.map(([command]) => command);
  expect(asked.filter((c) => c === "today_status")).toHaveLength(1);
  expect(asked.filter((c) => c === "today_tasks")).toHaveLength(1);
  await act(async () => root.unmount());
});
