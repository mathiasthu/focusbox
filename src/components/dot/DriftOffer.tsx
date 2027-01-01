// "Want a nudge if you drift off?": offers the focus guard while a block runs, until it is answered.
// A yes turns it on and is followed by what it needs to be useful on this task: the apps that belong
// to it, and, when macOS still has to say yes to it, reading the browser's tabs.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  automationMissing,
  blockedBrowser,
  guardAutomationStatus,
  guardRunningApps,
  READABLE_BROWSERS,
  type AllowedApp,
  type AutomationTarget,
} from "../../lib/focusGuard";
import { isSecondHalf } from "../../lib/doublePress";
import { minuteWord } from "../../lib/dotDial";
import { fixAutomation, useAutomationStatus } from "../AutomationPermissions";
import { CheckIcon } from "../icons";

/** The focus guard, as far as the offer needs it. App.tsx owns it. */
export interface DriftGuard {
  on: boolean;
  /** It is off, and the offer was never answered. */
  ask: boolean;
  graceSecs: number;
  /** A yes turns the guard on. */
  answer: (yes: boolean) => void;
  /** These apps belong to the task on the clock. */
  allow: (bundleIds: string[]) => void;
  /** While held, the guard is on but asks nothing. */
  hold: (on: boolean) => void;
}

/** The last three are one line that goes by itself. "partly": on, but the browser's tabs can't be read. */
type Step = "offer" | "apps" | "site" | "on" | "partly" | "later";

/** The guard waits this long after the last press. Someone who walks off halfway said yes after all. */
const HOLD_MS = 2 * 60_000;
const SAID_MS = 7000;
const FADE_MS = 250;
/** A browser that hangs may not hold up the next step. */
const STATUS_MS = 1500;

export interface Offer {
  step: Step | null;
  graceSecs: number;
  apps: AllowedApp[];
  /** A browser is running that is not among the apps, because its sites count one by one. */
  sites: boolean;
  picked: string[];
  browser: AutomationTarget | null;
  going: boolean;
  answer: (yes: boolean) => void;
  toggle: (bundleId: string) => void;
  done: () => void;
  allow: () => void;
  skip: () => void;
}

/** Whether the questions are over and only the last line shows. */
export const isSaid = (step: Step | null) => step === "on" || step === "partly" || step === "later";

/** Where the offer is. Kept outside the screen it is drawn on, so a block that ends in the middle
 *  of it doesn't lose the rest. `taskKey`: the task on the clock, which the picked apps are for. */
export function useDriftOffer(guard: DriftGuard | null, taskKey: string | null): Offer {
  /** Null = nothing asked yet, or all of it done. */
  const [at, setAt] = useState<Step | null>(null);
  const [apps, setApps] = useState<AllowedApp[]>([]);
  const [withSites, setWithSites] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [asked, setAsked] = useState<AutomationTarget | null>(null);
  const [presses, setPresses] = useState(0);
  const [going, setGoing] = useState(false);
  const busy = useRef(false);
  const guardNow = useRef(guard);
  guardNow.current = guard;

  useEffect(() => setPicked([]), [taskKey]);

  const said = isSaid(at);
  const answering = at !== null && !said;
  // Turned off in Settings with questions still open: they have nothing left to be about.
  const on = !!guard?.on;
  useEffect(() => {
    if (answering && !on) setAt(null);
  }, [answering, on]);
  useEffect(() => {
    if (!answering) return;
    guardNow.current?.hold(true);
    const t = window.setTimeout(() => guardNow.current?.hold(false), HOLD_MS);
    return () => {
      window.clearTimeout(t);
      guardNow.current?.hold(false);
    };
  }, [answering, at, presses]);
  useEffect(() => {
    if (!said) return;
    const fade = window.setTimeout(() => setGoing(true), SAID_MS - FADE_MS);
    const end = window.setTimeout(() => {
      setGoing(false);
      setAt(null);
    }, SAID_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(end);
    };
  }, [said]);

  // macOS answers in its own window, or in System Settings: look again when the user is back.
  const { targets, refresh } = useAutomationStatus(at === "site");
  const browser = targets.find((t) => t.bundleId === asked?.bundleId) ?? asked;
  const seen = !!browser && !automationMissing(browser.status);
  // This browser is settled. Each one has its own permission, so there may be another to ask about.
  useEffect(() => {
    if (at === "site" && seen) void sites();
  }, [at, seen, asked?.bundleId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** One press at a time: what follows it may take a moment. */
  const press = (what: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPresses((n) => n + 1);
    void what().finally(() => {
      busy.current = false;
    });
  };
  async function sites() {
    const late = new Promise<AutomationTarget[]>((r) => window.setTimeout(() => r([]), STATUS_MS));
    const missing = blockedBrowser(await Promise.race([guardAutomationStatus(), late]));
    setAsked(missing);
    setAt(missing ? "site" : "on");
  }
  return {
    step: at ?? (guard?.ask ? "offer" : null),
    graceSecs: guard?.graceSecs ?? 30,
    apps,
    sites: withSites,
    picked,
    browser,
    going,
    answer: (yes) => {
      if (!yes) {
        guard?.answer(false);
        setAt("later");
        return;
      }
      press(async () => {
        guard?.hold(true); // with the yes, so the guard doesn't start in between
        guard?.answer(true);
        setAt("offer");
        // A whole browser would allow every site in it, and its tabs can be read.
        const running = await guardRunningApps();
        const usable = running.filter((a) => !READABLE_BROWSERS.includes(a.bundleId));
        setApps(usable);
        setWithSites(usable.length < running.length);
        setPicked([]);
        if (usable.length) setAt("apps");
        else await sites();
      });
    },
    toggle: (id) => {
      setPresses((n) => n + 1);
      setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
    },
    done: () =>
      press(async () => {
        if (picked.length) guard?.allow(picked);
        await sites();
      }),
    allow: () =>
      press(async () => {
        if (browser) await fixAutomation(browser, refresh);
      }),
    skip: () => setAt("partly"),
  };
}

export default function DriftOffer({ offer }: { offer: Offer }) {
  const { step } = offer;
  /** A second browser is a question of its own. */
  const id = step === "site" ? `site ${offer.browser?.bundleId}` : step;
  const box = useRef<HTMLDivElement>(null);
  // The pressed button goes with its step. When the keyboard was on it, it goes on in the next one.
  const was = useRef(id);
  const inside = useRef(false);
  const since = useRef(performance.now());
  if (was.current !== id) {
    was.current = id;
    since.current = performance.now();
    inside.current = !!box.current?.contains(document.activeElement);
  }
  useLayoutEffect(() => {
    if (inside.current) box.current?.querySelector("button")?.focus({ preventScroll: true });
    inside.current = false;
  }, [id]);

  if (!step) return null;
  const ask = (question: string, rest: ReactNode) => (
    <div
      className={`dt-offer dt-offer--${step}`}
      key={id}
      ref={box}
      role="group"
      aria-labelledby="dt-offer-q"
      onClickCapture={(e) => {
        if (isSecondHalf(since.current)) e.stopPropagation();
      }}
    >
      <p className="dt-offer__q" id="dt-offer-q">
        {question}
      </p>
      {rest}
    </div>
  );
  if (step === "offer") {
    const after = offer.graceSecs < 60 ? `${offer.graceSecs} seconds` : minuteWord(Math.round(offer.graceSecs / 60));
    return ask(
      "Want a nudge if you drift off?",
      <>
        <p className="dt-offer__sub">After {after} in another app or on another site, Focusbox covers the screen and asks if it's part of the task.</p>
        <div className="dt-offer__acts">
          <button type="button" className="dt-btn" onClick={() => offer.answer(true)}>
            Yes, ask me
          </button>
          <button type="button" className="dt-quiet" onClick={() => offer.answer(false)}>
            No thanks
          </button>
        </div>
      </>,
    );
  }
  if (step === "apps") {
    return ask(
      "Which apps do you need for this task?",
      <>
        <div className="dt-offer__apps" role="group" aria-labelledby="dt-offer-q">
          {offer.apps.map((a) => (
            <button key={a.bundleId} type="button" className="dt-app" aria-pressed={offer.picked.includes(a.bundleId)} onClick={() => offer.toggle(a.bundleId)}>
              <i>
                <CheckIcon size={11} strokeWidth={3} />
              </i>
              <span>{a.name}</span>
            </button>
          ))}
        </div>
        <div className="dt-offer__end">
          <p className="dt-offer__sub">Focusbox asks about the rest{offer.sites && ", and per site in your browser"}.</p>
          <button type="button" className="dt-btn" onClick={offer.done}>
            That's all
          </button>
        </div>
      </>,
    );
  }
  if (step === "site" && offer.browser) {
    const { name } = offer.browser;
    const no = offer.browser.status === "denied";
    return ask(
      no ? "Focusbox can't see which site you're on." : `Can Focusbox see which site is open in ${name}?`,
      <>
        <p className="dt-offer__sub">
          {no
            ? `In System Settings, under Automation, turn on ${name} for Focusbox.`
            : "It only reads the addresses of your tabs. Click Allow, then say yes when your Mac asks."}
        </p>
        <div className="dt-offer__acts">
          <button type="button" className="dt-btn" onClick={offer.allow}>
            {no ? "Open System Settings" : "Allow"}
          </button>
          <button type="button" className="dt-quiet" onClick={offer.skip}>
            Later
          </button>
        </div>
      </>,
    );
  }
  return (
    <p className={`dt-offer dt-offer--said${offer.going ? " is-going" : ""}`} key={step} role="status">
      {step === "later"
        ? "You can turn it on later in Settings, under Focus guard."
        : step === "partly"
          ? `It's on for apps. For websites, allow ${offer.browser?.name ?? "your browser"} later in Settings, under Focus guard.`
          : "It's on. After this block you can change it in Settings, under Focus guard."}
    </p>
  );
}
