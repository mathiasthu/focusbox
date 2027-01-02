// What the account screens say in each state. Drawn to plain HTML: no browser, so no clicks.
import "../lib/testDomShim";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncController } from "../hooks/useSync";
import type { PlanState } from "../lib/plan";
import { WITHDRAW } from "../lib/planTexts";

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
  hasPlan: true,
  paymentWait: null,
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
  checkPayment: none,
  cancelPaymentWait: () => {},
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
const signedOut = { email: null, status: "signed-out" as const, hasPlan: null };

function text(component: ComponentType<never>, props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(component as ComponentType<Record<string, unknown>>, props))
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');
}
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => words(m[1]));

/** Drawn without a browser, usePlan() says "unknown". This gives it another answer. */
let remembered: PlanState | null = null;
function rememberPlan() {
  vi.doMock("../lib/plan", async (original) => {
    const real = await original<typeof import("../lib/plan")>();
    return remembered === null ? real : { ...real, usePlan: () => remembered };
  });
}

async function account(over: Partial<SyncController> = {}, desktop = false): Promise<string> {
  vi.resetModules();
  rememberPlan();
  const w = window as unknown as Record<string, unknown>;
  if (desktop) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
  const { default: AccountSync } = await import("./AccountSync");
  return text(AccountSync as ComponentType<never>, { sync: { ...base, ...over } });
}

beforeEach(() => {
  localStorage.clear();
  remembered = null;
});

const PARTS = ["Google and iCloud Calendar", "Todoist beside the timer", "Ask Claude, with your own Claude key", "Sync between your computers"];
const BUY = ["Yearly plan, $60 a year", "Monthly plan, $7 a month"];
/** Anything that asks for money. */
const OFFER = /\$|plan costs|Yearly|Monthly|By buying/;

describe("signed out", () => {
  it("says in one sentence what the server can see (51)", async () => {
    expect(words(await account(signedOut))).toContain(
      "The server can see your email address, when you sync and how much data there is, but never what you wrote.",
    );
  });

  it("says what is free, what the plan holds and costs, and that signing in syncs", async () => {
    const said = words(await account(signedOut, true));
    expect(said).toContain("The timer, tasks, notes and habits are free");
    expect(said).toContain("The plan costs $7 a month, or $60 a year after 7 free days. It renews until you cancel.");
    for (const part of PARTS) expect(said).toContain(part);
    expect(said).toContain("With the plan, your tasks, notes, habits and settings are then synced too, end-to-end encrypted.");
    expect(buttons(await account(signedOut, true))).toEqual(expect.arrayContaining(["Create account", "Log in"]));
  });

  it("says in the browser version which parts need the app", async () => {
    const note = "Here in the browser, the plan adds sync. The other parts work in the Mac and Windows app.";
    expect(words(await account(signedOut))).toContain(note);
    expect(words(await account(signedOut, true))).not.toContain(note);
    const free = { billingEnabled: true, syncEnabled: false, hasPlan: false };
    expect(words(await account(free))).toContain(note);
    expect(words(await account(free, true))).not.toContain(note);
  });

  it("has what the server can see below the buttons, so they stay in view", async () => {
    const said = words(await account(signedOut));
    expect(said.indexOf("The server can see")).toBeGreaterThan(said.indexOf("Forgot password?"));
    expect(said).toContain("You only need an account for the plan.");
  });

  it("points a new person to Create account after a wrong log-in", async () => {
    const hint = "Incorrect email or password. New here? Press Create account below.";
    const failed = { status: "error" as const, lastError: "Incorrect email or password." };
    expect(words(await account({ ...signedOut, ...failed }))).toContain(hint);
    expect(words(await account({ signInExpired: true, ...failed }))).not.toContain("New here? Press"); // has an account
    expect(words(await account({ ...signedOut, ...failed, lastError: "Couldn't reach the sync server." }))).not.toContain("New here? Press");
  });

  it("links to the terms and the privacy page where an account is made", async () => {
    expect(words(await account(signedOut))).toContain("By creating an account you accept the terms and the privacy policy .");
    expect(words(await account({ signInExpired: true, status: "needs-relogin" }))).not.toContain("you accept");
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

  it("says that logging in keeps the plan, and never offers to buy", async () => {
    const said: Record<PlanState, string> = {
      yes: "Log in again to keep the plan open and your devices in step.",
      unknown: "Log in again to keep the plan open and your devices in step.",
      expired: "Log in again and it opens. You don't have to buy it again.",
      no: "Log in again to use your account.",
    };
    for (const state of Object.keys(said) as PlanState[]) {
      remembered = state;
      const text = words(await account({ ...expired, billingEnabled: true, syncEnabled: false, hasPlan: false }));
      expect(text).toContain(said[state]);
      expect(text).not.toMatch(OFFER);
    }
  });
});

describe("logging out (6b)", () => {
  it("says on the desktop that the data stays", async () => {
    const kept = "Logging out keeps your tasks, notes and habits on this computer.";
    expect(words(await account({}, true))).toContain(kept);
    expect(words(await account({}, false))).not.toContain(kept);
  });

  it("says what closes, only to someone who has the plan", async () => {
    const closes = "The calendars, Todoist, suggestions and Ask Claude close until you log in again. What you connected is kept.";
    for (const over of [{}, { signInExpired: true, status: "needs-relogin" as const }]) {
      for (const [state, there] of [["yes", true], ["unknown", true], ["no", false], ["expired", false]] as const) {
        remembered = state;
        expect(words(await account(over, true)).includes(closes), state).toBe(there);
        expect(words(await account(over, false))).not.toContain(closes); // in the browser there is only sync
      }
    }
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
  const paid = { billingEnabled: true, syncEnabled: true, hasPlan: true };
  const offer = { billingEnabled: true, syncEnabled: false, hasPlan: false };

  it("has the button to withdraw wherever there is or was a plan to withdraw from", async () => {
    const has = async (over: Record<string, unknown>) => buttons(await account(over, true)).includes(WITHDRAW);
    expect(WITHDRAW).toBe("Withdraw from the contract here"); // the words of the EU rule
    expect(await has({ ...paid, subscriptionStatus: "active" })).toBe(true);
    expect(await has({ ...paid, subscriptionStatus: "trialing" })).toBe(true);
    expect(await has({ ...paid, syncEnabled: false, subscriptionStatus: "past_due", status: "paused" })).toBe(true);
    expect(await has({ ...offer, trialAvailable: false, subscriptionStatus: "canceled" })).toBe(true);
    expect(await has({ ...paid, subscriptionStatus: "none" })).toBe(false); // included for free
  });

  it("offers it with what it holds, what it costs and what to know before paying, yearly first", async () => {
    const html = await account(offer, true);
    const said = words(html);
    for (const part of PARTS) expect(said).toContain(part);
    expect(said).toContain("It renews until you cancel.");
    expect(said).toContain("Anthropic charges you for that separately.");
    expect(said).toContain("You can do that at any time in Settings, with Manage subscription.");
    expect(said).toContain("Google hasn't checked Focusbox yet, so it shows a warning");
    expect(said).toContain("Try it right after you buy, while you can still get your money back.");
    expect(said).toContain("within 14 days after your first payment. Anywhere else you have 48 hours. Fill in the form at focusbox.net/withdraw.");
    expect(buttons(html)).not.toContain(WITHDRAW); // nothing bought yet
    expect(said).toContain("By buying the plan you accept the terms and the privacy policy .");
    expect(buttons(html).filter((b) => /plan/.test(b))).toEqual(BUY);
    expect(html).toMatch(/account__btn--primary"[^>]*>Yearly/);
    expect(said).toContain("Not synced. Sync is part of the plan.");
    expect(html).not.toContain("account__status--error"); // nothing is broken
    expect(buttons(html)).not.toContain("Sync now"); // it couldn't do anything
  });

  it("says what is paid and when, and promises the trial only while there is one", async () => {
    const first = words(await account({ ...offer, trialAvailable: true }));
    expect(first).toContain("The yearly plan is free for 7 days, then you pay $60. Cancel before that and you pay nothing.");
    expect(first).toContain("The monthly plan has no free days: you pay $7 today.");
    const again = words(await account({ ...offer, trialAvailable: false, subscriptionStatus: "canceled" }));
    expect(again).not.toMatch(/trial|free days/i);
    expect(again).toContain("You pay today.");
    expect(again).toContain("Your plan has ended. Your tasks, notes and habits are still here");
    expect(words(await account(offer))).not.toContain("has ended");
  });

  it("shows the date when there is one, and nothing odd when there isn't", async () => {
    const end = Date.UTC(2027, 0, 3, 12);
    const date = new Date(end).toLocaleDateString();
    expect(words(await account({ ...paid, subscriptionStatus: "active", currentPeriodEnd: end }))).toContain(
      `You have the plan. It renews on ${date}, unless you have cancelled it.`,
    );
    expect(words(await account({ ...paid, subscriptionStatus: "trialing", currentPeriodEnd: end }))).toContain(
      `Free trial until ${date}. After that you pay, unless you have cancelled it.`,
    );
    const unknown = words(await account({ ...paid, subscriptionStatus: "active" }, true));
    expect(unknown).toContain("You have the plan. Manage subscription");
    expect(words(await account({ ...paid, subscriptionStatus: "trialing", currentPeriodEnd: NaN }, true))).toContain("Free trial Manage subscription");
  });

  it("an account with free access reads that, without a button that can't work", async () => {
    // also after an old subscription, and after an upload that was refused for no good reason
    for (const over of [{}, { subscriptionStatus: "canceled" }, { syncEnabled: false, status: "paused" as const }]) {
      const html = await account({ ...paid, ...over });
      expect(words(html)).toContain("The plan is included with this account.");
      expect(buttons(html)).not.toContain("Manage subscription");
      expect(words(html)).not.toMatch(OFFER);
    }
  });

  it("a failed card speaks of the plan, and of what is paused", async () => {
    const html = await account({ ...paid, syncEnabled: false, subscriptionStatus: "past_due", status: "paused" }, true);
    expect(words(html)).toContain(
      "The payment for your plan failed. The rest of the plan stays open while Stripe tries your card again. Update your card to keep the plan.",
    );
    expect(words(html)).toContain("Sync is paused until your payment goes through");
    expect(buttons(html)).toContain("Update payment");
    expect(words(html)).not.toMatch(OFFER);
  });

  it("offers nothing before the server answered", async () => {
    const asking = { hasPlan: null, billingEnabled: false, syncEnabled: true };
    const html = await account(asking);
    expect(words(html)).toContain("Focusbox is asking the server about your plan.");
    expect(buttons(html)).toContain("Check again");
    expect(words(html)).not.toMatch(OFFER);
    remembered = "expired";
    const long = words(await account(asking));
    expect(long).toContain("Connect to the internet and check again. You don't have to buy it again.");
    expect(long).not.toMatch(OFFER);
  });

  it("a server that sells nothing shows nothing about it", async () => {
    const said = words(await account({ billingEnabled: false, hasPlan: true }));
    expect(said).not.toMatch(OFFER);
    expect(said).not.toContain("The plan is included");
  });

  it("waits for a payment with a way to ask at once and a way out, and offers nothing meanwhile", async () => {
    const html = await account({ ...offer, paymentWait: "waiting" }, true);
    expect(words(html)).toContain("Waiting for your payment");
    expect(buttons(html)).toEqual(expect.arrayContaining(["Check again", "Cancel waiting"]));
    expect(words(html)).not.toMatch(OFFER);
  });

  it("after ten minutes it warns against paying twice, with the offer back", async () => {
    const html = await account({ ...offer, paymentWait: "over" }, true);
    expect(words(html)).toContain("Focusbox hasn't seen your payment. If you did pay, don't pay again");
    expect(buttons(html)).toEqual(expect.arrayContaining(["Check again", ...BUY]));
  });
});

describe("buying the plan", () => {
  it("opens exactly the address it got, and stops waiting when that fails", async () => {
    vi.resetModules();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    const { buyPlan } = await import("../lib/payment");
    const sync = { startCheckout: vi.fn(async () => "https://checkout.stripe.com/c/x"), cancelPaymentWait: vi.fn() };
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    await buyPlan(sync, "annual");
    expect(sync.startCheckout).toHaveBeenCalledWith("annual");
    expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/x");
    expect(sync.cancelPaymentWait).not.toHaveBeenCalled();
    assign.mockImplementation(() => {
      throw new Error("blocked");
    });
    await expect(buyPlan(sync, "annual")).rejects.toThrow("blocked");
    expect(sync.cancelPaymentWait).toHaveBeenCalledOnce();
    assign.mockRestore();
  });
});

describe("back from the payment page", () => {
  it("reads it once, takes it out of the address and leaves the rest", async () => {
    vi.resetModules();
    const { takeBillingReturn, billingReturn } = await import("../lib/billingReturn");
    const go = (path: string) => window.history.replaceState(null, "", path);
    go("/?a=1&billing=success");
    expect(takeBillingReturn()).toBe("success");
    expect(window.location.search).toBe("?a=1");
    expect(billingReturn()).toBe("success");
    expect(takeBillingReturn()).toBeNull();
    expect(billingReturn()).toBe("success"); // useSync asks later
    go("/?billing=cancel");
    expect(takeBillingReturn()).toBe("cancel");
    expect(window.location.href).toBe("http://localhost/");
    go("/?billing=<b>");
    expect(takeBillingReturn()).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("sends someone who bought it in the app back there", async () => {
    vi.resetModules();
    const { BillingReturnText } = await import("./BillingReturn");
    const said = (back: string) => words(text(BillingReturnText as ComponentType<never>, { back, onClose() {} }));
    expect(said("success")).toContain("Your payment is done");
    expect(said("success")).toContain("Go back to it. The plan opens there by itself");
    expect(said("cancel")).toContain("No payment was made");
  });
});

describe("deleting the account", () => {
  // The question comes after a press on the button, and there are no presses here.
  it("says what happens to the plan", async () => {
    vi.resetModules();
    const { whatGoes } = await import("./DeleteAccount");
    expect(whatGoes("subscribed", false)).toContain("ends your plan at once. The rest of the period isn't refunded");
    expect(whatGoes("subscribed", false)).toContain("focusbox.net/withdraw, before or after you delete the account");
    expect(whatGoes("subscribed", true)).toContain("You won't be billed for it.");
    expect(whatGoes("included", false)).toContain("the plan that is included with this account ends");
    expect(whatGoes("none", false)).not.toContain("plan");
    expect(whatGoes("asking", false)).toContain("if you have one");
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
  async function notice(expired: boolean, desktop = false) {
    vi.resetModules();
    rememberPlan();
    const w = window as unknown as Record<string, unknown>;
    if (desktop) w.__TAURI_INTERNALS__ = {};
    else delete w.__TAURI_INTERNALS__;
    const m = await import("./SyncNotice");
    return { ...m, html: text(m.default as ComponentType<never>, { expired, onLogIn() {} }) };
  }

  it("shows only while the sign-in is expired", async () => {
    expect((await notice(false)).html).toBe("");
    expect(words((await notice(true)).html)).toBe(
      "Sync has stopped. Log in again to keep your devices in step. Log in Not today",
    );
  });

  it("says until when the plan stays open, and never offers to buy it", async () => {
    const { savePlan, PLAN_OFFLINE_MS } = await import("../lib/plan");
    const checkedAt = Date.now() - 86_400_000;
    savePlan({ account: "a", active: true, checkedAt });
    remembered = "yes";
    const yes = words((await notice(true, true)).html);
    expect(yes).toContain(`The plan stays open until ${new Date(checkedAt + PLAN_OFFLINE_MS).toLocaleDateString()}.`);
    remembered = "expired";
    const expired = words((await notice(true, true)).html);
    expect(expired).toContain("Log in again and it opens. You don't have to buy it again.");
    for (const said of [yes, expired]) expect(said).not.toMatch(OFFER);
    expect(words((await notice(true)).html)).toContain("Sync has stopped. Log in again to keep your devices in step."); // browser
    remembered = "no"; // nothing of theirs stopped
    expect((await notice(true)).html).toBe("");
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
