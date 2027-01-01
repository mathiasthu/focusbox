// Up to v0.2.81 the two businesses of the person who makes Focusbox were built into everyone's app:
// in the focus guard's rules and in the order of the tasks. Both are lists of the user's own now
// (Settings > Focus guard > Your projects, Settings > Today > Projects that go first). This file
// hands the old rules over once, and only to an app that was used for these businesses. Nobody else
// gets them or sees their names.
//
// It may be deleted, with its two calls (loadGuardLists in focusGuard.ts, firstProjectsFor in
// todaySettings.ts) and its test, once his Mac has run a version that has it: from then on both
// lists are saved there, under "focusbox-guard-projects" and "focusbox-today-first".
import type { GuardProject } from "./focusGuard";
import { MAKES_MONEY, type FirstProjects } from "./todayRank";

const CLAUDE_APP = "com.anthropic.claudefordesktop";

const guardProjects = (): GuardProject[] => [
  {
    name: "Luxvps",
    words: ["luxvps"],
    apps: [CLAUDE_APP],
    domains: ["luxvps.net", "billing.luxvps.net", "claude.ai"],
    hints: { words: ["whmcs", "billing", "ticket", "tickets"], domains: ["luxvps.net", "billing.luxvps.net"] },
    replies: ["billing.luxvps.net"],
  },
  {
    name: "Momentum",
    words: ["momentum", "momentumminds"],
    apps: [CLAUDE_APP],
    domains: ["momentumminds.net", "claude.ai"],
    hints: { words: ["website"], domains: ["momentumminds.net"] },
  },
];

// "Momentum" alone is an ordinary word: someone else's "keep the momentum" may not bring them.
const NAMED = /(?:^|[^\p{L}\p{N}])(?:luxvps|momentum ?minds)(?![\p{L}\p{N}])/iu;
// The tasks Today showed last, and the projects that go first once they have moved over (below).
const TODAY_KEYS = ["focusbox-today-cache-v3", "focusbox-today-first"];
const IN_TODAY = new RegExp(`"project":"\\s*(?:luxvps|momentum minds)\\s*"|"why":"${MAKES_MONEY}"`, "i");

function inToday(): boolean {
  try {
    return TODAY_KEYS.some((k) => IN_TODAY.test(localStorage.getItem(k) ?? ""));
  } catch {
    return false;
  }
}

/**
 * The guard's old rules, when this app was used for one of the businesses: a task something was
 * allowed for names it, or it is a project in Todoist. Null without such a sign.
 */
export function oldGuardProjects(tasks: string[]): GuardProject[] | null {
  return tasks.some((t) => NAMED.test(t)) || inToday() ? guardProjects() : null;
}

/** The projects that went first, when a task in Todoist sits in one of them. Null without one. */
export function oldFirstProjects(tasks: { project: string }[]): FirstProjects | null {
  const names = ["Luxvps", "Momentum Minds"];
  const mine = names.map((n) => n.toLowerCase());
  return tasks.some((t) => mine.includes(t.project.trim().toLowerCase())) ? { names, why: MAKES_MONEY } : null;
}
