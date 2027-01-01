// The two businesses that were built into everyone's app until v0.2.81 move into the lists of the
// one person they belong to. Nothing may change for him, and nobody else may get them.
import "./testDomShim";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AllowOverrides, GuardLists } from "./focusGuard";
import type { TodayTask } from "./todayRank";

const store = vi.hoisted(() => ({ data: {} as Record<string, unknown>, fail: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { remove?: string[] }) => {
    if (cmd === "app_store_write") for (const k of args?.remove ?? []) delete store.data[k];
    if (cmd !== "app_store_read") return null;
    if (store.fail) throw "it did not work";
    return { ...store.data };
  },
}));

const PROJECTS = "focusbox-guard-projects";
const FIRST = "focusbox-today-first";
/** The tasks Today showed last, as v0.2.81 kept them. */
const CACHE = "focusbox-today-cache-v3";
const today = (...projects: string[]) =>
  JSON.stringify({ day: "2027-01-01", ranked: projects.map((project, i) => ({ task: { id: `${i}`, content: "Some task", project }, title: "Some task", reason: "" })), source: "local" });

/** A start of the app on a Mac that has this saved. */
async function start(overrides: AllowOverrides | null) {
  vi.resetModules();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  store.data = overrides ? { focusGuardAllow: overrides } : {};
  const guard = await import("./focusGuard");
  const settings = await import("./todaySettings");
  return { ...guard, ...settings, lists: await guard.loadGuardLists() };
}
const allow = (...domains: string[]) => ({ apps: [], domains });
const prefsOn = (g: typeof import("./focusGuard")) => ({ ...g.DEFAULT_GUARD_PREFS, enabled: true });

beforeEach(() => {
  localStorage.clear();
  store.data = {};
  store.fail = false;
});

// ---- the rules as v0.2.81 had them ------------------------------------------------------
const CODE = {
  apps: ["com.microsoft.VSCode", "com.apple.Terminal", "com.googlecode.iterm2", "com.anthropic.claudefordesktop"],
  domains: ["github.com", "claude.ai"],
};
const CLAUDE = { apps: ["com.anthropic.claudefordesktop"], domains: ["claude.ai"] };
const BUSINESSES = [
  { name: "Luxvps", words: ["luxvps"] },
  { name: "Momentum", words: ["momentum", "momentumminds"] },
];
type List = { apps: string[]; domains: string[] };
const KEYWORDS: [string[], List][] = [
  [["dm", "dms", "leads", "lead", "outreach", "instagram"], allow("instagram.com")],
  [["linkedin"], allow("linkedin.com")],
  [["whmcs", "luxvps", "billing", "ticket", "tickets"], allow("luxvps.net", "billing.luxvps.net")],
  [["code", "coding", "dev", "build", "bug", "bugs", "fix", "feature", "deploy", "ship", "release", "repo", "github", "focusbox", "claude", "app", "tauri", "website"], CODE],
  [["email", "emails", "gmail", "inbox"], allow("mail.google.com")],
  [["momentum", "momentumminds", "website"], allow("momentumminds.net")],
  [["luxvps", "momentum", "momentumminds"], CLAUDE],
  [["notion"], { apps: ["notion.id"], domains: ["notion.so"] }],
  [["todoist"], { apps: ["com.todoist.mac.Todoist"], domains: ["todoist.com"] }],
];
const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
const businesses = (t: string) => BUSINESSES.filter((b) => b.words.some((w) => words(t).has(w))).map((b) => b.name);
function oldAllow(task: string, overrides: AllowOverrides): List {
  const lists = KEYWORDS.filter(([keys]) => keys.some((k) => words(task).has(k))).map(([, l]) => l);
  const reply = /\b(?:(?:reply|respond)(?:ing)?\s+to|answer(?:ing)?)\s+(?:(?:a|the|our|all)\s+)?customers?\b/i;
  if (reply.test(task) && !businesses(task).length) lists.push(allow("billing.luxvps.net"));
  const own = task.trim().toLowerCase().replace(/\s+/g, " ");
  for (const [k, l] of Object.entries(overrides)) if (k === own || businesses(k).some((b) => businesses(task).includes(b))) lists.push(l);
  return { apps: [...new Set(lists.flatMap((l) => l.apps))].sort(), domains: [...new Set(lists.flatMap((l) => l.domains))].sort() };
}

const TITLES = [
  "Luxvps logo", "LUXVPS: pick a font", "luxvpsish", "Luxvps and Momentum stickers", "deploy luxvps website build", "Reply to Luxvps customers",
  "WHMCS ticket", "billing", "Tickets for the train", "Momentum newsletter", "Keep the momentums", "Momentum website copy", "momentumminds.net footer", "New website",
  "Reply to a customer about shipping", "Respond to customers after lunch", "Answer customer questions", "Answering all customers by email", "Reply to Momentum customers",
  "Customer research", "Reply to customerCare", "Send 20 DMs", "LinkedIn leads for Momentum", "Fix Focusbox crash", "clear inbox", "notion page", "todoist cleanup",
  "Read and meditate", "Call the bank", "constructor", "",
];
const SAVED: AllowOverrides = {
  "luxvps logo": { apps: ["com.example.sketch"], domains: ["fonts.example.org"] },
  "momentum newsletter": allow("mail.example.org"),
  "read and meditate": allow("books.example.org"),
  "new website": allow("example.net"),
};

describe("the focus guard's rules", () => {
  it("nothing changes for him: every task gets exactly what it got before, from the first config on", async () => {
    const g = await start(SAVED);
    expect(g.lists.projects.map((p) => p.name)).toEqual(["Luxvps", "Momentum"]);
    for (const t of TITLES) {
      const c = g.buildGuardConfig(prefsOn(g), { text: t, done: false }, "running", g.lists);
      expect({ apps: [...c.allowApps].sort(), domains: [...c.allowDomains].sort() }, t).toEqual(oldAllow(t, SAVED));
      expect(g.projectsIn(t, g.lists.projects), t).toEqual(businesses(t));
    }
  });

  it("they are written down in the same step, so the next start has them without looking again", async () => {
    await start({ "luxvps poster": allow("a.com") });
    const again = await start(null); // the added sites are gone, the projects are not
    expect(again.lists.projects.map((p) => p.name)).toEqual(["Luxvps", "Momentum"]);
  });

  it.each(["luxvps poster", "momentum minds poster", "footer of momentumminds.net"])("a task called %s is enough", async (task) => {
    expect((await start({ [task]: allow("a.com") })).lists.projects).toHaveLength(2);
  });

  it("a stranger gets nothing, and nothing is written", async () => {
    const saved: (AllowOverrides | null)[] = [null, {}, { "send dms": allow("a.com") }, { "luxvpsish momentums": allow("a.com") }, { "keep the momentum": allow("a.com") }];
    localStorage.setItem(CACHE, today("Momentum", "Home"));
    for (const o of saved) {
      const g = await start(o);
      expect(g.lists.projects).toEqual([]);
      expect(localStorage.getItem(PROJECTS)).toBeNull();
    }
  });

  it("without the saved tasks nothing is decided: a later start still moves them", async () => {
    store.fail = true;
    expect((await start({ "luxvps poster": allow("a.com") })).lists).toEqual({ overrides: {}, projects: [] });
    expect(localStorage.getItem(PROJECTS)).toBeNull();
    store.fail = false;
    expect((await start({ "luxvps poster": allow("a.com") })).lists.projects).toHaveLength(2);
  });

  it.each(["Luxvps", " momentum minds "])("so is a task in the Todoist project '%s' among the ones Today showed last", async (project) => {
    localStorage.setItem(CACHE, today("Home", project));
    expect((await start({ "send dms": allow("a.com") })).lists.projects).toHaveLength(2);
  });

  it("a title can't pass for a project", async () => {
    localStorage.setItem(CACHE, today("Home").replace("Some task", JSON.stringify('"project":"Luxvps"').slice(1, -1)));
    expect(JSON.parse(localStorage.getItem(CACHE)!).ranked[0].task.content).toBe('"project":"Luxvps"');
    expect((await start(null)).lists.projects).toEqual([]);
  });

  it("without any of that at the first start, they come once the order of the tasks has moved", async () => {
    const g = await start(null);
    expect(g.lists.projects).toEqual([]);
    g.firstProjectsFor([{ project: "Luxvps" }]);
    expect((await start(null)).lists.projects).toHaveLength(2);
  });

  it("once the list is changed or emptied they never come back", async () => {
    const saved = { "luxvps poster": allow("a.com") };
    const g = await start(saved);
    g.storeGuardProjects(g.lists.projects.filter((p) => p.name === "Momentum"));
    expect((await start(saved)).lists.projects.map((p) => p.name)).toEqual(["Momentum"]);
    g.storeGuardProjects([]);
    expect((await start(saved)).lists).toEqual({ overrides: saved, projects: [] } satisfies GuardLists);
  });

  it("someone with a list of their own keeps it, whatever their tasks are called", async () => {
    const g = await start(null);
    g.storeGuardProjects(g.addGuardProject([], "Acme", "acme.com").next);
    expect((await start({ "luxvps poster": allow("a.com") })).lists.projects.map((p) => p.name)).toEqual(["Acme"]);
  });
});

describe("the order of the tasks", () => {
  const task = (project: string, id = project): TodayTask => ({ id, content: `Task ${id}`, project, priority: 4, due: "2026-12-11", deadline: null, labels: [], minutes: 20, parentId: null });

  it("nothing changes for him: the same order and the same words on the card", async () => {
    const g = await start(null);
    const { localRank } = await import("./todayRank");
    const tasks = [task("Home"), task(" momentum minds "), task("LUXVPS")];
    const first = g.firstProjectsFor(tasks);
    expect(first).toEqual({ names: ["Luxvps", "Momentum Minds"], why: "Makes money" });
    const r = localRank(tasks, "2026-12-11", [], first);
    expect(r.map((x) => x.task.id)).toEqual([" momentum minds ", "LUXVPS", "Home"]);
    expect(r[1].reason).toBe("P1 · Makes money (LUXVPS) · 20 min · Due today");
    // One of them is enough, and it is written down.
    expect(g.getFirstProjects()).toEqual(first);
    expect(g.firstProjectsFor([task("Home")])).toEqual(first);
  });

  it("a stranger gets nothing and nothing is written, so a later load can still decide", async () => {
    const g = await start(null);
    for (const tasks of [[], [task("Home"), task("Momentum"), task("Luxvps old")]]) {
      expect(g.firstProjectsFor(tasks).names).toEqual([]);
      expect(localStorage.getItem(FIRST)).toBeNull();
    }
    expect(g.firstProjectsFor([task("Luxvps")]).names).toHaveLength(2);
  });

  it("once the list is changed or emptied they never come back", async () => {
    const g = await start(null);
    const his = g.firstProjectsFor([task("Luxvps")]);
    const one = g.withoutFirstProject(his, "Luxvps");
    g.storeFirstProjects(one);
    expect(g.firstProjectsFor([task("Luxvps")])).toEqual({ names: ["Momentum Minds"], why: "Makes money" });
    const none = g.withoutFirstProject(one, "Momentum Minds");
    g.storeFirstProjects(none);
    expect(g.firstProjectsFor([task("Luxvps")])).toEqual({ names: [], why: "Goes first" });
    g.storeFirstProjects(g.withFirstProject(none, "Home"));
    expect(g.firstProjectsFor([task("Luxvps")])).toEqual({ names: ["Home"], why: "Goes first" });
  });

  it("reads what it stored leniently", async () => {
    const g = await start(null);
    for (const [raw, names] of [["{bad", []], ["null", []], ['{"names":["A",3,""]}', ["A"]]] as const) {
      localStorage.setItem(FIRST, raw);
      expect(g.getFirstProjects()?.names).toEqual(names);
    }
  });
});

describe("log out and erase", () => {
  it("takes both lists, and with them the reason to bring them back", async () => {
    (globalThis as Record<string, unknown>).document ??= { addEventListener: () => {}, visibilityState: "visible" };
    const g = await start({ "luxvps poster": allow("a.com") });
    g.storeFirstProjects(g.withFirstProject({ names: [], why: "Goes first" }, "Home"));
    localStorage.setItem(CACHE, today("Luxvps"));
    expect([localStorage.getItem(PROJECTS), localStorage.getItem(FIRST)]).not.toContain(null);
    const { eraseDevice } = await import("./eraseDevice");
    await eraseDevice({ includeKeys: false, allAccounts: false });
    expect([localStorage.getItem(PROJECTS), localStorage.getItem(FIRST)]).toEqual([null, null]);
    const again = (await import("./focusGuard")).loadGuardLists;
    expect(await again()).toEqual({ overrides: {}, projects: [] });
  });
});
