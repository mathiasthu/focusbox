// What the account screens say in each state. Drawn to plain HTML: no browser, so no clicks.
import "../lib/testDomShim";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncController } from "../hooks/useSync";

const none = async () => {};
const base: SyncController = {
  ready: true,
  canAutoReload: () => true,
  status: "idle",
  email: "sam@example.com",
  lastSyncedAt: null,
  lastError: null,
  recoveryKey: null,
  recoveryKeyIsRotation: false,
  newRecoveryKey: null,
  newRecoveryKeyUnsure: false,
  signInExpired: false,
  notUploaded: false,
  keptNotes: 0,
  hadNotesConflict: false,
  stashedOwners: [],
  dataSetAsideThisSession: false,
  dataSetAsideReason: null,
  billingEnabled: false,
  syncEnabled: true,
  subscriptionStatus: "none",
  currentPeriodEnd: null,
  trialAvailable: true,
  signup: none,
  login: none,
  recover: none,
  logout: none,
  logoutAndErase: async () => true,
  syncNow: () => {},
  dismissRecoveryKey: () => {},
  notifyTasksChanged: () => {},
  notifyHabitsChanged: () => {},
  notifyNotesChanged: () => undefined,
  notifySettingsChanged: () => {},
  startCheckout: async () => "",
  openPortal: async () => "",
  listConflicts: async () => [],
  getConflict: async (key) => ({ key, doc: null, updatedAt: 0 }),
  restoreConflict: none,
  discardConflict: none,
  keepNotesCopy: none,
  ownsStoredData: async () => false,
  tookOtherTabsNote: none,
  keepOverwrittenNote: none,
  deleteAccount: none,
  restoreStash: none,
  discardStash: none,
  prepareRecoveryKey: () => {},
  activateRecoveryKey: none,
  cancelRecoveryKey: () => {},
};
const signedOut = { email: null, status: "signed-out" as const };

function text(component: ComponentType<never>, props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(component as ComponentType<Record<string, unknown>>, props))
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');
}
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => words(m[1]));

async function account(over: Partial<SyncController> = {}, desktop = false): Promise<string> {
  vi.resetModules();
  const w = window as unknown as Record<string, unknown>;
  if (desktop) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
  const { default: AccountSync } = await import("./AccountSync");
  return text(AccountSync as ComponentType<never>, { sync: { ...base, ...over } });
}

beforeEach(() => localStorage.clear());

describe("signed out", () => {
  it("says in one sentence what the server can see (51)", async () => {
    expect(words(await account(signedOut))).toContain(
      "The server can see your email address, when you sync and how much data there is, but never what you wrote.",
    );
  });

  it("offers a password (21)", async () => {
    expect(buttons(await account(signedOut))).toContain("Suggest one");
  });
});

describe("an expired sign-in (5)", () => {
  const expired = { signInExpired: true, status: "needs-relogin" as const };

  it("shows the log-in form, also after a wrong password", async () => {
    for (const over of [expired, { ...expired, status: "error" as const, lastError: "Incorrect email or password." }]) {
      const html = await account(over);
      expect(words(html)).toContain("Your session expired.");
      expect(buttons(html)).toEqual(["Log in", "Forgot password?", "Log out"]);
    }
  });
});

describe("logging out (6b)", () => {
  it("says on the desktop that the data stays", async () => {
    const kept = "Logging out keeps your tasks, notes and habits on this computer.";
    expect(words(await account({}, true))).toContain(kept);
    expect(words(await account({}, false))).not.toContain(kept);
  });

  async function choice(over: Partial<SyncController>) {
    const { default: LogOutChoice } = await import("./LogOutChoice");
    return text(LogOutChoice as ComponentType<never>, { sync: { ...base, ...over }, onClose() {}, onError() {} });
  }
  const main = (html: string) => words(html.match(/<button[^>]*--primary[^>]*>(.*?)<\/button>/)![1]);

  it("makes erasing the main button only when everything is uploaded", async () => {
    expect(main(await choice({ notUploaded: false }))).toBe("Log out and erase");
    const waiting = await choice({ notUploaded: true });
    expect(main(waiting)).toBe("Keep notes on this device");
    expect(words(waiting)).toContain("some changes may not be uploaded yet");
  });
});

describe("the plan (40, 41)", () => {
  const paid = { billingEnabled: true, syncEnabled: true };
  const offer = { billingEnabled: true, syncEnabled: false };

  it("promises the trial only while there is one", async () => {
    expect(words(await account({ ...offer, trialAvailable: true }))).toContain("7-day free trial");
    const again = words(await account({ ...offer, trialAvailable: false, subscriptionStatus: "canceled" }));
    expect(again).not.toMatch(/trial/i);
    expect(again).toContain("Both bill today.");
  });

  it("shows the date when there is one, and nothing odd when there isn't", async () => {
    const end = Date.UTC(2027, 0, 3, 12);
    const date = new Date(end).toLocaleDateString();
    expect(words(await account({ ...paid, subscriptionStatus: "active", currentPeriodEnd: end }))).toContain(`Subscribed, renews ${date}`);
    expect(words(await account({ ...paid, subscriptionStatus: "trialing", currentPeriodEnd: end }))).toContain(
      `Free trial until ${date}, then billed unless you cancel.`,
    );
    const unknown = words(await account({ ...paid, subscriptionStatus: "active" }));
    expect(unknown).toContain("Subscribed Manage subscription");
    expect(words(await account({ ...paid, subscriptionStatus: "trialing", currentPeriodEnd: NaN }))).toContain("Free trial Manage subscription");
  });
});

describe("replacing the recovery key (13, 36)", () => {
  it("shows the new key with a Copy button and asks for the password", async () => {
    const html = await account({ newRecoveryKey: "NEW-KEY" });
    expect(html).toContain("NEW-KEY");
    expect(html).toContain('placeholder="Current password"');
    expect(buttons(html)).toEqual(expect.arrayContaining(["Copy", "Cancel", "Replace recovery key"]));
  });

  it("says to keep both after a lost answer, and can't be put away then", async () => {
    const html = await account({ newRecoveryKey: "NEW-KEY", newRecoveryKeyUnsure: true });
    expect(words(html)).toContain("either key may be the working one now. Keep both");
    expect(buttons(html)).toContain("Try again");
    expect(buttons(html)).not.toContain("Cancel");
  });
});

describe("data from other accounts (30)", () => {
  async function stash(over: Partial<SyncController>) {
    const { default: OwnerStash } = await import("./OwnerStash");
    const entry = { tag: "t", taskCount: 1, habitCount: 0, notePreview: "a note", savedAt: 1 };
    // set aside in this session: the list starts open
    return words(text(OwnerStash as ComponentType<never>, { sync: { ...base, stashedOwners: [entry], dataSetAsideThisSession: true, ...over } }));
  }

  it("doesn't promise an undo while signed in", async () => {
    const html = await stash({});
    expect(html).toContain("Swapping back doesn't undo that");
    expect(html).not.toContain("can swap back");
    expect(await stash({ email: null })).toContain("You can swap back the same way.");
  });
});

describe("backups the account had no room for (19)", () => {
  it("says so above the list", async () => {
    vi.resetModules();
    const { keptText } = await import("./NotesConflicts");
    expect(keptText(1)).toContain("One backup is only on this device");
    expect(keptText(3)).toContain("3 backups are only on this device");
  });
});

describe("clearing the focus stats (39)", () => {
  it("says when parked tasks would go with them", async () => {
    vi.resetModules();
    (globalThis as Record<string, unknown>).document ??= { addEventListener: () => {}, visibilityState: "visible" };
    (window as unknown as Record<string, unknown>).addEventListener ??= () => {};
    const { clearQuestion } = await import("./GuardStats");
    expect(clearQuestion(0)).toBe("Clear everything recorded so far?");
    expect(clearQuestion(1)).toContain("1 parked task that isn't in Todoist yet");
    expect(clearQuestion(2)).toContain("2 parked tasks that aren't in Todoist yet");
  });
});

describe("the notice in the main window (5)", () => {
  async function notice(expired: boolean) {
    vi.resetModules();
    const m = await import("./SyncNotice");
    return { ...m, html: text(m.default as ComponentType<never>, { expired, onLogIn() {} }) };
  }

  it("shows only while the sign-in is expired", async () => {
    expect((await notice(false)).html).toBe("");
    expect(words((await notice(true)).html)).toBe(
      "Sync has stopped. Log in again to keep your devices in step. Log in Not today",
    );
  });

  it("can be put away for the day, and is back the next", async () => {
    const { putAway } = await notice(true);
    const { localDay } = await import("../lib/focusGuard");
    putAway(localDay(Date.now()));
    expect((await notice(true)).html).toBe("");
    putAway(localDay(Date.now() - 86_400_000));
    expect((await notice(true)).html).not.toBe("");
  });
});
