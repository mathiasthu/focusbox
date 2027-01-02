import "./testDomShim";
import { describe, expect, it, beforeEach } from "vitest";
import {
  automationAdvice,
  automationMissing,
  blockedBrowser,
  type AutomationStatus,
  type AutomationTarget,
  addAlwaysApp,
  addAlwaysDomain,
  addGuardProject,
  appDisplayName,
  DEFAULT_ALWAYS_ALLOW,
  getAlwaysAllow,
  getGuardProjects,
  getPausedUntil,
  mergedAllow,
  normalizeHostname,
  normalizePausedUntil,
  parseAlwaysAllow,
  parseGuardProjects,
  pauseUntil,
  removeAlwaysApp,
  removeAlwaysDomain,
  removeAdded,
  removeOverride,
  storeAlwaysAllow,
  storeGuardProjects,
  storePausedUntil,
  toastCopy,
  trimGuardProject,
  truncateForToast,
  parkResultMessage,
  parkPrompt,
  todoistHint,
  addedAllow,
  addOverride,
  projectsIn,
  aggregateStats,
  buildGuardConfig,
  defaultAllow,
  DEFAULT_GUARD_PREFS,
  effectiveAllow,
  getGuardPrefs,
  guardTask,
  isGuardSupported,
  isValidReason,
  localDay,
  normalizePrefs,
  normalizeTaskKey,
  parseOverrides,
  storeGuardPrefs,
  timerStateFromStatus,
  type GuardLogEntry,
  type GuardProject,
} from "./focusGuard";
import { oldGuardProjects } from "./oldBuiltIns";
import { START_OFF } from "./startNudge";

/** Nobody's projects: what everyone starts with. */
const NONE: GuardProject[] = [];
/** The businesses that were built in until v0.2.81, as they move into his list. */
const HIS = oldGuardProjects(["luxvps"])!;
const sorted = (list: string[]) => [...list].sort();

describe("normalizeTaskKey", () => {
  it("lowercases, trims and collapses whitespace", () => {
    expect(normalizeTaskKey("  Fix   the\tBUILD \n")).toBe("fix the build");
  });
  it("is stable for already-normalized text", () => {
    expect(normalizeTaskKey("write dms")).toBe("write dms");
  });
});

describe("defaultAllow (keyword map)", () => {
  it("maps outreach words to instagram", () => {
    expect(defaultAllow("Send 20 DMs", NONE).domains).toEqual(["instagram.com"]);
    expect(defaultAllow("leads batch", NONE).domains).toContain("instagram.com");
    expect(defaultAllow("Instagram outreach", NONE).domains).toEqual(["instagram.com"]);
  });
  it("matches whole words only, case-insensitively", () => {
    expect(defaultAllow("admin cleanup", NONE).domains).toEqual([]); // "dm" inside "admin"
    expect(defaultAllow("Codex review", NONE).apps).toEqual([]); // "code" inside "codex"
    expect(defaultAllow("CODE review", NONE).apps).toContain("com.microsoft.VSCode");
  });
  it("gives coding tasks the editor, terminals, Claude, GitHub and claude.ai", () => {
    const a = defaultAllow("focusbox: fix bug", NONE);
    expect(a.apps).toEqual([
      "com.microsoft.VSCode",
      "com.apple.Terminal",
      "com.googlecode.iterm2",
      "com.anthropic.claudefordesktop",
    ]);
    expect(a.domains).toEqual(["github.com", "claude.ai"]);
  });
  it("covers his businesses, from his list, and linkedin, email, notion, todoist for everyone", () => {
    expect(defaultAllow("WHMCS ticket", HIS)).toEqual({ apps: [], domains: ["luxvps.net", "billing.luxvps.net"] });
    expect(defaultAllow("LinkedIn connections", NONE).domains).toEqual(["linkedin.com"]);
    expect(defaultAllow("clear inbox", NONE).domains).toEqual(["mail.google.com"]);
    // "website" is both the Momentum site and dev work: it gets both.
    expect(sorted(defaultAllow("Momentum website copy", HIS).domains)).toEqual(["claude.ai", "github.com", "momentumminds.net"]);
    expect(sorted(defaultAllow("New website", HIS).domains)).toEqual(["claude.ai", "github.com", "momentumminds.net"]);
    expect(defaultAllow("Momentum newsletter", HIS).domains).toEqual(["momentumminds.net", "claude.ai"]);
    expect(defaultAllow("notion page", NONE)).toEqual({ apps: ["notion.id"], domains: ["notion.so"] });
    expect(defaultAllow("todoist cleanup", NONE)).toEqual({
      apps: ["com.todoist.mac.Todoist"],
      domains: ["todoist.com"],
    });
  });
  it("includes only the support host for customer replies without a named business", () => {
    const prefs = { ...DEFAULT_GUARD_PREFS, enabled: true };
    for (const title of ["REPLY to a customer about shipping", "Respond to customers after lunch", "Answer customer questions"]) {
      const line = { text: title, done: false };
      for (const task of [guardTask(line, null), guardTask(null, title)]) {
        const config = buildGuardConfig(prefs, task, "running", { overrides: {}, projects: HIS });
        expect(config.allowDomains).toEqual(["billing.luxvps.net"]);
        expect(config.allowApps).toEqual([]);
        expect(config.taskText).toBe(title);
      }
    }
  });
  it("keeps other work and saved business choices separate from customer replies", () => {
    for (const title of ["Review customer feedback", "Reply to the team", "Reply to Momentum customers", "Customer research", "Reply to customerCare"]) {
      expect(defaultAllow(title, HIS).domains).not.toContain("billing.luxvps.net");
    }
    const saved = { "luxvps poster": { apps: [], domains: ["example.org"] } };
    expect(effectiveAllow("Reply to a customer about shipping", saved, HIS).domains).toEqual(["billing.luxvps.net"]);
  });
  it("unions several keyword groups without duplicates", () => {
    const a = defaultAllow("deploy luxvps website build", HIS);
    expect(sorted(a.domains)).toEqual(["billing.luxvps.net", "claude.ai", "github.com", "luxvps.net", "momentumminds.net"]);
    expect(new Set(a.apps).size).toBe(a.apps.length);
  });
  it("gives dev work the coding tools, by whole word", () => {
    const fix = defaultAllow("Fix Focusbox crash", NONE);
    expect(fix.apps).toContain("com.anthropic.claudefordesktop");
    expect(fix.apps).toContain("com.apple.Terminal");
    for (const t of ["coding session", "dev setup", "ship 0.2.28", "release notes", "repo cleanup", "github issues", "claude prompt", "tauri window", "app store page", "new feature", "website footer"]) {
      expect(defaultAllow(t, NONE).apps).toContain("com.anthropic.claudefordesktop");
      expect(defaultAllow(t, NONE).domains).toEqual(expect.arrayContaining(["github.com", "claude.ai"]));
    }
    // Whole words only: these merely contain a keyword.
    for (const t of ["fixture review", "apples", "shipping labels", "developer survey", "appointment"]) {
      expect(defaultAllow(t, NONE).apps).not.toContain("com.anthropic.claudefordesktop");
    }
  });
  it("gives reading or meditating nothing (no Claude, no claude.ai)", () => {
    for (const t of ["Read and mediate", "Read and meditate"]) {
      const a = defaultAllow(t, NONE);
      expect(a.apps).not.toContain("com.anthropic.claudefordesktop");
      expect(a.domains).not.toContain("claude.ai");
      expect(mergedAllow(t, {}, NONE, getAlwaysAllow())).toEqual({ apps: [], domains: [] });
    }
  });
  it("is empty for an unknown task", () => {
    expect(defaultAllow("think about pricing", NONE)).toEqual({ apps: [], domains: [] });
  });
});

describe("one list per project", () => {
  const CLAUDE_APP = "com.anthropic.claudefordesktop";
  it("allows Claude for any task that names a project of his", () => {
    for (const t of ["Luxvps logo", "Draft the Luxvps poster", 'Print "Luxvps" stickers', "LUXVPS: pick a font", "Momentum Minds poster", "momentumminds.net footer"]) {
      expect(defaultAllow(t, HIS).apps).toContain(CLAUDE_APP);
      expect(defaultAllow(t, HIS).domains).toContain("claude.ai");
    }
    for (const t of ["Read and meditate", "Keep the momentums", "luxvpsish", "Call the bank"]) {
      expect(projectsIn(t, HIS)).toEqual([]);
      expect(defaultAllow(t, HIS).apps).toEqual([]);
    }
  });
  it("counts a yes for every task of the same project, also one saved earlier", () => {
    const saved = parseOverrides({ "luxvps logo": { apps: ["com.example.sketch"], domains: ["example.org"] } });
    const eff = effectiveAllow("Luxvps poster", saved, HIS);
    expect(eff.apps).toContain("com.example.sketch");
    expect(eff.domains).toContain("example.org");
    expect(addedAllow("Momentum Minds poster", saved, HIS)).toEqual({ apps: [], domains: [] });
    expect(addedAllow("Read and meditate", saved, HIS)).toEqual({ apps: [], domains: [] });
  });
  it("keeps a yes for a task without a project to that task", () => {
    const o = addOverride({}, normalizeTaskKey("Send DMs"), { app: "com.apple.Notes" });
    expect(addedAllow("Send more DMs", o, HIS)).toEqual({ apps: [], domains: [] });
    expect(addedAllow("Luxvps logo", o, HIS)).toEqual({ apps: [], domains: [] });
  });
  it("shares both ways for a task that names two projects", () => {
    const o = addOverride({}, normalizeTaskKey("Luxvps and Momentum stickers"), { domain: "a.com" });
    expect(projectsIn("Luxvps and Momentum stickers", HIS)).toEqual(["Luxvps", "Momentum"]);
    expect(addedAllow("Luxvps logo", o, HIS).domains).toEqual(["a.com"]);
    expect(addedAllow("Momentum Minds poster", o, HIS).domains).toEqual(["a.com"]);
  });
  it("removes it from every task that shares it, and leaves the rest alone", () => {
    const o = {
      "luxvps logo": { apps: [], domains: ["a.com", "b.com"] },
      "luxvps poster": { apps: [], domains: ["a.com"] },
      "send dms": { apps: [], domains: ["a.com"] },
    };
    const next = removeAdded(o, "Luxvps poster", { domain: "a.com" }, HIS);
    expect(next).toEqual({ "luxvps logo": { apps: [], domains: ["b.com"] }, "send dms": { apps: [], domains: ["a.com"] } });
    expect(removeAdded(o, "Luxvps poster", { domain: "zzz.com" }, HIS)).toBe(o);
  });
  it("sends the shared list to the watcher", () => {
    const c = buildGuardConfig(
      { ...DEFAULT_GUARD_PREFS, enabled: true },
      { text: "Luxvps poster", done: false },
      "running",
      { overrides: { "luxvps logo": { apps: ["com.example.sketch"], domains: [] } }, projects: HIS },
    );
    expect(c.taskKey).toBe("luxvps poster");
    expect(c.allowApps).toEqual([CLAUDE_APP, "com.example.sketch"]);
  });
});

describe("your projects", () => {
  beforeEach(() => localStorage.clear());
  const add = (list: GuardProject[], name: string, site = "") => {
    const r = addGuardProject(list, name, site);
    expect(r.error).toBeUndefined();
    return r.next;
  };

  it("a stranger starts without any, and no business of anyone else's is left in the rules", () => {
    expect(getGuardProjects()).toBeNull();
    for (const t of ["WHMCS ticket", "Billing for July", "Answer customer questions", "Luxvps logo", "Momentum newsletter", "Keep the momentum", "New website"]) {
      const a = defaultAllow(t, NONE);
      expect(a.domains.filter((d) => /luxvps|momentum/.test(d))).toEqual([]);
      expect(projectsIn(t, NONE)).toEqual([]);
    }
    expect(defaultAllow("WHMCS ticket", NONE)).toEqual({ apps: [], domains: [] });
    expect(defaultAllow("Answer customer questions", NONE)).toEqual({ apps: [], domains: [] });
    // A website is still dev work.
    expect(defaultAllow("New website", NONE).domains).toEqual(["github.com", "claude.ai"]);
    // And two tasks with the same odd word don't share a list.
    expect(addedAllow("Keep the momentum", { "momentum for the team": { apps: [], domains: ["a.com"] } }, NONE).domains).toEqual([]);
  });

  it("a project of your own allows its site and shares one list between its tasks", () => {
    const list = add(NONE, "  Acme   Studio ", "https://www.acme-studio.com/team");
    expect(list).toEqual([{ name: "Acme Studio", words: ["acme studio"], apps: [], domains: ["acme-studio.com"] }]);
    for (const t of ["Acme Studio logo", "logo for ACME studio!", "acme-studio invoice"]) expect(projectsIn(t, list)).toEqual(["Acme Studio"]);
    // The whole name, in that order, and whole words.
    for (const t of ["Studio Acme", "Acme", "Acme Studios", "acmestudio"]) expect(projectsIn(t, list)).toEqual([]);
    const o = addOverride({}, normalizeTaskKey("Acme Studio logo"), { app: "com.example.sketch" });
    expect(effectiveAllow("Poster for Acme Studio", o, list)).toEqual({ apps: ["com.example.sketch"], domains: ["acme-studio.com"] });
    expect(effectiveAllow("Poster for Sam", o, list)).toEqual({ apps: [], domains: [] });
  });

  it("the same name again adds a site, and says so when there is nothing to add", () => {
    const list = add(NONE, "Acme", "acme.com");
    expect(add(list, "ACME", "acme.org")[0].domains).toEqual(["acme.com", "acme.org"]);
    expect(addGuardProject(list, "acme", "")).toEqual({ next: list, error: "Acme is already there." });
    expect(addGuardProject(list, "acme", "www.acme.com")).toEqual({ next: list, error: "Acme already has acme.com." });
    expect(addGuardProject(list, "Other", "not a site").error).toMatch(/site name/);
    expect(addGuardProject(list, " !! ", "acme.com").error).toMatch(/a name/);
  });

  it("words and sites can be taken out, but never the last word", () => {
    const [lux] = HIS;
    let list = trimGuardProject(HIS, "Luxvps", { domain: "billing.luxvps.net" });
    expect(list[0].domains).toEqual(["luxvps.net", "claude.ai"]);
    // Also where an extra word or a customer's question brought it.
    expect(defaultAllow("WHMCS ticket", list).domains).toEqual(["luxvps.net"]);
    expect(defaultAllow("Answer customer questions", list).domains).toEqual([]);
    list = trimGuardProject(HIS, "Luxvps", { word: "ticket" });
    expect(defaultAllow("Ticket for the train", list).domains).toEqual([]);
    expect(trimGuardProject(HIS, "Luxvps", { word: "luxvps" })[0].words).toEqual(lux.words);
    expect(trimGuardProject(HIS, "Momentum", { word: "momentum" })[1].words).toEqual(["momentumminds"]);
    expect(trimGuardProject(HIS, "Luxvps", { replies: true })[0].replies).toBeUndefined();
    expect(trimGuardProject(HIS, "Luxvps", { app: lux.apps[0] })[0].apps).toEqual([]);
  });

  it("is kept on this computer, and read back leniently", () => {
    storeGuardProjects(HIS);
    expect(getGuardProjects()).toEqual(HIS);
    storeGuardProjects([]);
    expect(getGuardProjects()).toEqual([]); // emptied is not the same as never written
    expect(parseGuardProjects("nope")).toEqual([]);
    expect(
      parseGuardProjects([null, { name: "" }, { name: "No words" }, { name: "A", words: [" A! ", 3], domains: ["https://a.com/x", "junk"], apps: "x", hints: 4, replies: [1] }]),
    ).toEqual([{ name: "A", words: ["a"], apps: [], domains: ["a.com"] }]);
    localStorage.setItem("focusbox-guard-projects", "{not json");
    expect(getGuardProjects()).toEqual([]);
  });
});

describe("per-task overrides", () => {
  it("adds to the right normalized key and merges with the defaults", () => {
    let o = addOverride({}, normalizeTaskKey("Send DMs"), { domain: "facebook.com" });
    o = addOverride(o, normalizeTaskKey("Send DMs"), { app: "com.apple.Notes" });
    const eff = effectiveAllow("  send   dms ", o, NONE);
    expect(eff.domains).toEqual(["instagram.com", "facebook.com"]);
    expect(eff.apps).toEqual(["com.apple.Notes"]);
    expect(effectiveAllow("other task", o, NONE)).toEqual({ apps: [], domains: [] });
  });
  it("returns the same object when nothing new is added", () => {
    const o = addOverride({}, "k", { domain: "a.com" });
    expect(addOverride(o, "k", { domain: "a.com" })).toBe(o);
    expect(addOverride(o, "k", {})).toBe(o);
  });
  it("takes a task named like something every object has for a plain task", () => {
    for (const name of ["constructor", "Constructor", "__proto__"]) {
      const key = normalizeTaskKey(name);
      expect(effectiveAllow(name, {}, NONE)).toEqual({ apps: [], domains: [] });
      expect(removeOverride({}, key, { domain: "a.com" })).toEqual({});
      const o = addOverride({}, key, { domain: "a.com" });
      expect(effectiveAllow(name, o, NONE).domains).toEqual(["a.com"]);
      // Stored and read back, then taken out again.
      const back = parseOverrides(JSON.parse(JSON.stringify(o)));
      expect(effectiveAllow(name, back, NONE).domains).toEqual(["a.com"]);
      expect(effectiveAllow(name, removeOverride(back, key, { domain: "a.com" }), NONE).domains).toEqual([]);
    }
  });
  it("parses stored overrides leniently", () => {
    expect(parseOverrides(null)).toEqual({});
    expect(parseOverrides([1, 2])).toEqual({});
    expect(parseOverrides({ k: { apps: ["a", 3], domains: "nope" }, bad: 5 })).toEqual({
      k: { apps: ["a"], domains: [] },
    });
  });
});

describe("isValidReason", () => {
  it("needs 10 characters after trimming", () => {
    expect(isValidReason(undefined)).toBe(false);
    expect(isValidReason("")).toBe(false);
    expect(isValidReason("   short    ")).toBe(false);
    expect(isValidReason("123456789")).toBe(false);
    expect(isValidReason("  1234567890  ")).toBe(true);
  });
  it("counts characters, not UTF-16 units", () => {
    expect(isValidReason("😀".repeat(9))).toBe(false);
    expect(isValidReason("😀".repeat(10))).toBe(true);
  });
});

describe("timerStateFromStatus", () => {
  it("maps Timer.tsx statuses", () => {
    expect(timerStateFromStatus("focusing")).toBe("running");
    expect(timerStateFromStatus("paused")).toBe("paused");
    expect(timerStateFromStatus("set timer")).toBe("idle");
    expect(timerStateFromStatus("time's up")).toBe("idle");
  });
});

describe("buildGuardConfig", () => {
  const prefs = { ...DEFAULT_GUARD_PREFS, enabled: true };
  it("sends the task, its allow-list and the workday days", () => {
    const c = buildGuardConfig(prefs, { text: "Fix Focusbox bug", done: false }, "running", { overrides: {}, projects: NONE });
    expect(c.hasTask).toBe(true);
    expect(c.taskKey).toBe("fix focusbox bug");
    expect(c.allowDomains).toContain("github.com");
    expect(c.workday.days).toEqual([1, 2, 3, 4, 5, 6]);
    expect(c.graceSecs).toBe(30);
    expect(c.blur).toBe(true); // always blurred behind a solid card since 0.2.44
    expect(c.idleAfterSecs).toBe(180);
  });
  it("treats a done or missing card as no task", () => {
    expect(buildGuardConfig(prefs, { text: "x", done: true }, "running", { overrides: {}, projects: NONE }).hasTask).toBe(false);
    expect(buildGuardConfig(prefs, null, "running", { overrides: {}, projects: NONE })).toMatchObject({ hasTask: false, taskText: "", allowApps: [] });
  });
});

describe("prefs", () => {
  beforeEach(() => localStorage.clear());
  it("default to off with a 30s grace and a 10-19 Bangkok workday", () => {
    expect(getGuardPrefs()).toEqual(DEFAULT_GUARD_PREFS);
    expect(DEFAULT_GUARD_PREFS.enabled).toBe(false);
  });
  it("idle threshold: 1/2/3/5/10 minutes, default 3, anything else falls back", () => {
    expect(DEFAULT_GUARD_PREFS.idleMins).toBe(3);
    for (const m of [1, 2, 3, 5, 10]) expect(normalizePrefs({ idleMins: m }).idleMins).toBe(m);
    for (const bad of [0, 4, 15, -1, "5", null]) expect(normalizePrefs({ idleMins: bad }).idleMins).toBe(3);
  });

  it("blur defaults to Off and an old saved On is switched Off exactly once", () => {
    expect(DEFAULT_GUARD_PREFS.blur).toBe(false);
    // Saved by an older build: no version marker, blur On (the old default).
    localStorage.setItem("focusbox-focus-guard", JSON.stringify({ enabled: true, graceSecs: 60, blur: true }));
    const migrated = getGuardPrefs();
    expect(migrated.blur).toBe(false);
    expect(migrated.enabled).toBe(true);
    expect(migrated.graceSecs).toBe(60);
    expect(JSON.parse(localStorage.getItem("focusbox-focus-guard")!).v).toBe(2);
    // The user turns it back On: respected from now on.
    storeGuardPrefs({ ...migrated, blur: true });
    expect(getGuardPrefs().blur).toBe(true);
    expect(getGuardPrefs().blur).toBe(true);
  });

  it("round-trip through localStorage", () => {
    const p = { ...DEFAULT_GUARD_PREFS, enabled: true, graceSecs: 60, workday: { ...DEFAULT_GUARD_PREFS.workday, enabled: true, start: "09:30" } };
    storeGuardPrefs(p);
    expect(getGuardPrefs()).toEqual(p);
  });
  it("reject bad values field by field", () => {
    expect(normalizePrefs({ enabled: "yes", graceSecs: 7, workday: { start: "25:00", end: "9", tz: "  " } })).toEqual(
      DEFAULT_GUARD_PREFS,
    );
    localStorage.setItem("focusbox-focus-guard", "{not json");
    expect(getGuardPrefs()).toEqual(DEFAULT_GUARD_PREFS);
  });
});

describe("normalizeHostname", () => {
  it("strips scheme, www, userinfo, port, path and wildcard, then lowercases", () => {
    expect(normalizeHostname("https://WWW.GitHub.com/foo?x=1#y")).toBe("github.com");
    expect(normalizeHostname("  notion.so  ")).toBe("notion.so");
    expect(normalizeHostname("*.luxvps.net")).toBe("luxvps.net");
    expect(normalizeHostname("user@billing.luxvps.net:8443/admin")).toBe("billing.luxvps.net");
    expect(normalizeHostname("mail.google.com.")).toBe("mail.google.com");
  });
  it("rejects anything that isn't a dotted hostname", () => {
    for (const bad of ["", "localhost", "github", "not a site", "foo_bar.com", "-x.com", "x-.com", "a..com", "192.168.1.1", "https://", "/path/only"]) {
      expect(normalizeHostname(bad)).toBeNull();
    }
  });
});

describe("always-allowed list", () => {
  beforeEach(() => localStorage.clear());
  it("starts empty on a new install", () => {
    expect(DEFAULT_ALWAYS_ALLOW).toEqual({ apps: [], domains: [] });
    expect(getAlwaysAllow()).toEqual({ apps: [], domains: [] });
  });
  const OLD_SEEDED = {
    apps: [
      { bundleId: "com.anthropic.claudefordesktop", name: "Claude" },
      { bundleId: "com.apple.Terminal", name: "Terminal" },
      { bundleId: "com.googlecode.iterm2", name: "iTerm" },
      { bundleId: "com.microsoft.VSCode", name: "VS Code" },
    ],
    domains: ["claude.ai"],
  };
  it("migration: a list holding only the old seed becomes empty", () => {
    localStorage.setItem("focusbox-guard-always-allow", JSON.stringify(OLD_SEEDED));
    expect(getAlwaysAllow()).toEqual({ apps: [], domains: [] });
    expect(JSON.parse(localStorage.getItem("focusbox-guard-always-allow")!).v).toBe(2);
  });
  it("migration: the user's own additions survive", () => {
    localStorage.setItem(
      "focusbox-guard-always-allow",
      JSON.stringify({
        apps: [...OLD_SEEDED.apps, { bundleId: "com.tinyspeck.slackmacgap", name: "Slack" }],
        domains: ["claude.ai", "figma.com"],
      }),
    );
    expect(getAlwaysAllow()).toEqual({
      apps: [{ bundleId: "com.tinyspeck.slackmacgap", name: "Slack" }],
      domains: ["figma.com"],
    });
  });
  it("migration runs once: re-adding Claude afterwards sticks", () => {
    localStorage.setItem("focusbox-guard-always-allow", JSON.stringify(OLD_SEEDED));
    const migrated = getAlwaysAllow();
    storeAlwaysAllow(addAlwaysApp(migrated, { bundleId: "com.anthropic.claudefordesktop", name: "Claude" }));
    expect(getAlwaysAllow().apps.map((a) => a.bundleId)).toEqual(["com.anthropic.claudefordesktop"]);
    expect(getAlwaysAllow().apps.map((a) => a.bundleId)).toEqual(["com.anthropic.claudefordesktop"]);
    storeAlwaysAllow({ apps: [], domains: [] });
    expect(getAlwaysAllow()).toEqual({ apps: [], domains: [] }); // an emptied list stays empty
  });
  it("adds and removes apps and sites without duplicates", () => {
    let a = { apps: [], domains: [] } as ReturnType<typeof getAlwaysAllow>;
    a = addAlwaysApp(a, { bundleId: "com.tinyspeck.slackmacgap", name: "Slack" });
    expect(addAlwaysApp(a, { bundleId: "com.tinyspeck.slackmacgap", name: "Slack" })).toBe(a);
    const r = addAlwaysDomain(a, "https://www.Figma.com/file/x");
    expect(r.error).toBeUndefined();
    a = r.next;
    expect(a.domains).toEqual(["figma.com"]);
    expect(addAlwaysDomain(a, "figma.com").error).toMatch(/already/);
    expect(addAlwaysDomain(a, "not a site").error).toBeTruthy();
    a = removeAlwaysDomain(removeAlwaysApp(a, "com.tinyspeck.slackmacgap"), "figma.com");
    expect(a).toEqual({ apps: [], domains: [] });
  });
  it("parses stored data leniently", () => {
    expect(
      parseAlwaysAllow({
        apps: [{ bundleId: "x.y" }, { bundleId: "" }, 7, { bundleId: "x.y", name: "dup" }],
        domains: ["GitHub.com", "bad", 3, "github.com"],
      }),
    ).toEqual({ apps: [{ bundleId: "x.y", name: "x.y" }], domains: ["github.com"] });
    expect(parseAlwaysAllow("nope")).toEqual({ apps: [], domains: [] });
  });
  it("shows known apps by name", () => {
    expect(appDisplayName("com.microsoft.VSCode")).toBe("VS Code");
    expect(appDisplayName("a.b", [{ bundleId: "a.b", name: "Thing" }])).toBe("Thing");
    expect(appDisplayName("unknown.app")).toBe("unknown.app");
  });
});

describe("allow-list merge", () => {
  it("unions keyword defaults, the task's overrides and the always list", () => {
    const always = { apps: [{ bundleId: "com.apple.Terminal", name: "Terminal" }], domains: ["claude.ai", "figma.com"] };
    const overrides = { "send dms": { apps: ["com.apple.Notes"], domains: ["facebook.com"] } };
    expect(mergedAllow("Send DMs", overrides, NONE, always)).toEqual({
      apps: ["com.apple.Notes", "com.apple.Terminal"],
      domains: ["instagram.com", "facebook.com", "claude.ai", "figma.com"],
    });
    const code = mergedAllow("fix bug", {}, NONE, always);
    expect(code.apps.filter((a) => a === "com.apple.Terminal")).toHaveLength(1);
    expect(code.domains.filter((d) => d === "claude.ai")).toHaveLength(1);
    expect(mergedAllow("   ", overrides, NONE, always)).toEqual({ apps: [], domains: [] });
  });
  it("buildGuardConfig sends the merged list and the pause", () => {
    const c = buildGuardConfig(
      { ...DEFAULT_GUARD_PREFS, enabled: true },
      { text: "think", done: false },
      "running",
      { overrides: {}, projects: NONE },
      { apps: [{ bundleId: "a.b", name: "A" }], domains: ["x.com"] },
      12345.9,
    );
    expect(c.allowApps).toEqual(["a.b"]);
    expect(c.allowDomains).toEqual(["x.com"]);
    expect(c.pausedUntil).toBe(12345);
  });
  it("removeOverride drops one entry and the task once empty", () => {
    const o = { k: { apps: ["a"], domains: ["x.com"] } };
    const one = removeOverride(o, "k", { app: "a" });
    expect(one).toEqual({ k: { apps: [], domains: ["x.com"] } });
    expect(removeOverride(one, "k", { domain: "x.com" })).toEqual({});
    expect(removeOverride(o, "k", { app: "zzz" })).toBe(o);
    expect(removeOverride(o, "missing", { app: "a" })).toBe(o);
  });
});

describe("pause", () => {
  beforeEach(() => localStorage.clear());
  const now = 1_700_000_000_000;
  it("clamps the length to 1–240 minutes", () => {
    expect(pauseUntil(now, 15)).toBe(now + 15 * 60_000);
    expect(pauseUntil(now, 0)).toBe(now + 60_000);
    expect(pauseUntil(now, 10_000)).toBe(now + 240 * 60_000);
    expect(pauseUntil(now, Number.NaN)).toBe(now + 15 * 60_000);
  });
  it("expires: a past, garbage or absurdly distant pause reads as none", () => {
    expect(normalizePausedUntil(now + 1000, now)).toBe(now + 1000);
    expect(normalizePausedUntil(now, now)).toBe(0);
    expect(normalizePausedUntil(now - 1, now)).toBe(0);
    expect(normalizePausedUntil("abc", now)).toBe(0);
    expect(normalizePausedUntil(now + 2 * 24 * 3600_000, now)).toBe(0);
  });
  it("survives a restart via localStorage, and Resume clears it", () => {
    storePausedUntil(now + 30 * 60_000);
    expect(getPausedUntil(now)).toBe(now + 30 * 60_000);
    expect(getPausedUntil(now + 31 * 60_000)).toBe(0); // auto-expired
    storePausedUntil(0);
    expect(localStorage.getItem("focusbox-guard-paused-until")).toBeNull();
  });
});

describe("park toast", () => {
  it("maps each park result to its copy", () => {
    expect(toastCopy("sent")).toEqual({ title: "Parked in Todoist", ok: true });
    expect(toastCopy("queued")).toEqual({ title: "Saved, goes to Todoist when you're online", ok: false });
    expect(toastCopy("local")).toEqual({ title: "Saved in your tasks", ok: true });
    // Without a key it goes to Focusbox's own list, so this one only means the key couldn't be read.
    expect(toastCopy("no_token")).toEqual({ title: "Saved. Your Todoist key can't be read now", ok: false });
    expect(toastCopy("auth_blocked")).toEqual({ title: "Todoist key rejected. Saved until fixed", ok: false });
    expect(toastCopy("rejected").ok).toBe(false);
    expect(toastCopy("something new").title).toBe("Parked");
  });
  it("truncates the parked text to 40 characters with an ellipsis", () => {
    expect(truncateForToast("  Reply to   Anna  ")).toBe("Reply to Anna");
    const forty = "x".repeat(40);
    expect(truncateForToast(forty)).toBe(forty);
    const long = "Look into the weird caching bug in the sync server tomorrow";
    const out = truncateForToast(long);
    expect(out.endsWith("…")).toBe(true);
    expect([...out].length).toBeLessThanOrEqual(40);
    expect(out).toBe("Look into the weird caching bug in the…");
    expect(truncateForToast("😀".repeat(41))).toBe("😀".repeat(39) + "…");
  });
});

describe("parkResultMessage", () => {
  it("tells the user when the saved Todoist key was rejected", () => {
    expect(parkResultMessage("auth_blocked")).toMatch(/key rejected, check Settings/);
    expect(parkResultMessage("sent")).toBe("Parked in Todoist.");
    expect(parkResultMessage("local")).toBe("Saved in your tasks.");
  });
  it("never sends anyone to Settings for a key they don't need", () => {
    for (const r of ["local", "no_token"]) {
      expect(`${toastCopy(r).title} ${parkResultMessage(r)}`).not.toMatch(/add|settings/i);
    }
  });
});

describe("where \"Save it for later\" says it goes", () => {
  it("names the place, or none when it isn't known yet", () => {
    expect(parkPrompt("tasks")).toBe("What came up? It goes to your task list, so you can let it go for now.");
    expect(parkPrompt("todoist")).toBe("What came up? It goes to your Todoist inbox, so you can let it go for now.");
    expect(parkPrompt("")).toBe("What came up? It's saved for later, so you can let it go for now.");
  });
});

describe("the line about Todoist under the guard's settings", () => {
  const status = { configured: true, queued: 0, authBlocked: false };
  it("is silent when nothing waits, with or without a key", () => {
    for (const plan of [true, false]) {
      expect(todoistHint(status, plan)).toBeNull();
      expect(todoistHint({ ...status, configured: false }, plan)).toBeNull();
    }
  });
  it("says what still waits for Todoist", () => {
    expect(todoistHint({ ...status, queued: 1 }, true)).toEqual({ text: "1 parked task is waiting to go to Todoist.", fix: false });
    expect(todoistHint({ ...status, queued: 2 }, false)).toEqual({ text: "2 parked tasks are waiting to go to Todoist.", fix: false });
  });
  it("asks for a key only from someone with the plan, and only when something waits for it", () => {
    expect(todoistHint({ ...status, configured: false, queued: 2 }, true)).toEqual({ text: "2 parked tasks are waiting for a Todoist key.", fix: true });
    expect(todoistHint({ ...status, authBlocked: true }, true)).toMatchObject({ text: expect.stringMatching(/refused/), fix: true });
    for (const s of [{ ...status, configured: false, queued: 2 }, { ...status, authBlocked: true, queued: 2 }]) {
      const said = todoistHint(s, false)!;
      expect(said.fix).toBe(false);
      expect(said.text).not.toMatch(/key/);
    }
    expect(todoistHint({ ...status, authBlocked: true }, false)).toBeNull();
  });
});

describe("off-Tauri", () => {
  it("reports the guard as unsupported", async () => {
    expect(await isGuardSupported()).toBe(false);
  });
});

describe("aggregateStats", () => {
  // Local-time timestamps so the day buckets don't depend on the machine's zone.
  const at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).getTime();
  const e = (over: Partial<GuardLogEntry>): GuardLogEntry => ({ ts: at(5, 10), kind: "drift", task: "Fix build", ...over });

  it("buckets per local day, newest first, and always includes today", () => {
    const out = aggregateStats([e({ ts: at(3, 23, 59) }), e({ ts: at(4, 0, 1) })], at(6, 9));
    expect(out.map((d) => d.day)).toEqual(["2026-10-06", "2026-10-04", "2026-10-03"]);
    expect(out[0]).toMatchObject({ focusedMinutes: 0, drifts: 0, topDrift: [], switches: [], parked: [] });
  });

  it("sums away time into minutes, separately from focused time", () => {
    const [today] = aggregateStats(
      [
        e({ kind: "away_secs", secs: 60 }),
        e({ kind: "away_secs", secs: 60 }),
        e({ kind: "away_secs", secs: 40 }),
        e({ kind: "focused_secs", secs: 60 }),
      ],
      at(5, 18),
    );
    expect(today.awayMinutes).toBe(3); // 160s rounds to 3
    expect(today.focusedMinutes).toBe(1);
  });

  it("sums focused time into minutes", () => {
    const out = aggregateStats(
      [e({ kind: "focused_secs", secs: 60 }), e({ kind: "focused_secs", secs: 60 }), e({ kind: "focused_secs", secs: 45 })],
      at(5, 18),
    );
    expect(out[0].focusedMinutes).toBe(3); // 165s rounds to 3
  });

  it("counts drifts and ranks the top 5 sites/apps", () => {
    const drifts = [
      ...Array(4).fill(e({ domain: "youtube.com", app: "Google Chrome" })),
      ...Array(3).fill(e({ app: "Slack" })),
      e({ domain: "x.com" }),
      e({ domain: "reddit.com" }),
      e({ domain: "news.ycombinator.com" }),
      e({ app: "Mail" }),
    ];
    const [today] = aggregateStats(drifts, at(5, 18));
    expect(today.drifts).toBe(11);
    expect(today.topDrift).toEqual([
      { label: "youtube.com", count: 4 },
      { label: "Slack", count: 3 },
      { label: "Mail", count: 1 },
      { label: "news.ycombinator.com", count: 1 },
      { label: "reddit.com", count: 1 },
    ]);
  });

  it("collects switch reasons and parked items from both the nudge and the new-task prompt", () => {
    const [today] = aggregateStats(
      [
        e({ kind: "switch", reason: "server is down, urgent", ts: at(5, 11) }),
        e({ kind: "newtask_switch", reason: "client call moved up", ts: at(5, 12) }),
        e({ kind: "switch", ts: at(5, 13) }), // no reason: not listed
        e({ kind: "park", app: "Google Chrome", domain: "youtube.com", reason: "watch talk later", ts: at(5, 14) }),
        e({ kind: "newtask_park", task: "Reply to Anna", ts: at(5, 15) }),
        e({ kind: "back", reason: "was checking docs" }),
        e({ kind: "allow" }),
      ],
      at(5, 18),
    );
    expect(today.switches).toEqual([
      { task: "Fix build", reason: "server is down, urgent", ts: at(5, 11) },
      { task: "Fix build", reason: "client call moved up", ts: at(5, 12) },
    ]);
    expect(today.parked).toEqual([
      { text: "watch talk later", ts: at(5, 14) },
      { text: "Reply to Anna", ts: at(5, 15) },
    ]);
    expect(today.drifts).toBe(0);
  });

  it("reads the parked text from `text`, with the reason kept separately", () => {
    const [today] = aggregateStats(
      [e({ kind: "park", text: "read the RFC", reason: "third drift, got curious", ts: at(5, 9) })],
      at(5, 18),
    );
    expect(today.parked).toEqual([{ text: "read the RFC", ts: at(5, 9) }]);
  });

  it("localDay pads months and days", () => {
    expect(localDay(new Date(2026, 0, 2, 3).getTime())).toBe("2026-01-02");
  });
});

describe("automation permissions", () => {
  const t = (name: string, purpose: "browser", status: AutomationStatus): AutomationTarget => ({
    bundleId: name,
    name,
    purpose,
    status,
  });

  it("only denied and never-asked need the user", () => {
    expect(automationMissing("denied")).toBe(true);
    expect(automationMissing("needs_consent")).toBe(true);
    expect(automationMissing("granted")).toBe(false);
    expect(automationMissing("not_running")).toBe(false);
    expect(automationMissing("unknown")).toBe(false);
  });

  it("blockedBrowser ignores allowed browsers", () => {
    expect(blockedBrowser([t("Safari", "browser", "granted")])).toBeNull();
    const chrome = t("Google Chrome", "browser", "denied");
    expect(blockedBrowser([t("Safari", "browser", "not_running"), chrome])).toBe(chrome);
  });

  it("advice names the app and where to switch it on", () => {
    expect(automationAdvice(t("Google Chrome", "browser", "denied"))).toContain("turn on Google Chrome");
    expect(automationAdvice(t("Safari", "browser", "not_running"))).toBe("Open Safari to check.");
  });
});

describe("start nudge preferences", () => {
  it("defaults", () => {
    expect(DEFAULT_GUARD_PREFS.startNudge).toEqual({ enabled: false, start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect(normalizePrefs(null).startNudge.days).not.toBe(DEFAULT_GUARD_PREFS.startNudge.days);
    expect(normalizePrefs({ enabled: true, graceSecs: 30 }).startNudge).toEqual(DEFAULT_GUARD_PREFS.startNudge);
  });
  it("normalizes stored values", () => {
    expect(normalizePrefs({ startNudge: { enabled: true, start: "08:30", end: "17:00", days: [5, 1, 1, 9, 0, 3] } }).startNudge)
      .toEqual({ enabled: true, start: "08:30", end: "17:00", days: [1, 3, 5] });
    expect(normalizePrefs({ startNudge: { days: [] } }).startNudge.days).toEqual([]);
    expect(normalizePrefs({ startNudge: { start: "25:00", days: "all" } }).startNudge).toEqual(DEFAULT_GUARD_PREFS.startNudge);
    expect(normalizePrefs({ startNudge: { days: ["1", 2.5, 3] } }).startNudge.days).toEqual([3]);
    expect(normalizePrefs({ startNudge: "x" }).startNudge).toEqual(DEFAULT_GUARD_PREFS.startNudge);
  });
});

describe("guardTask", () => {
  it("picks the Focus line, else the Today timer title", () => {
    expect(guardTask({ text: "Write the DMs", done: false }, "Send the slides to Sam")).toEqual({ text: "Write the DMs", done: false });
    expect(guardTask({ text: "Write the DMs", done: true }, "Send the slides to Sam")).toEqual({ text: "Send the slides to Sam", done: false });
    expect(guardTask(null, "  ")).toBeNull();
  });
  it("feeds buildGuardConfig and carries the start payload", () => {
    const prefs = { ...DEFAULT_GUARD_PREFS, enabled: true };
    const c = buildGuardConfig(prefs, guardTask(null, "Send the slides to Sam"), "running", { overrides: {}, projects: NONE });
    expect([c.hasTask, c.taskKey, c.start]).toEqual([true, "send the slides to sam", START_OFF]);
  });
});
