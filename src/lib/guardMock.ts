// The focus guard for the local "mock" preview build only (vite build --mode mock): its settings and
// the offer on the focus screen in a browser, without a Mac app behind them. Never part of a real
// build: focusGuard.ts imports this only when MODE === "mock". All apps are invented.
//
//   ?guard=1     this Mac has the guard (without it: a PC, or the web)
//   ?apps=0      no other apps are running, ?apps=many a full Dock
//   ?tabs=ok     macOS lets Focusbox read the browser's tabs, ?tabs=off it said no before,
//                ?tabs=no the answer to the question is no. Without it: never asked
import type { AllowedApp, AutomationStatus, AutomationTarget, GuardConfigPayload } from "./focusGuard";

const params = new URLSearchParams(window.location.search);
const tabs = params.get("tabs");
let chrome: AutomationStatus = tabs === "ok" ? "granted" : tabs === "off" ? "denied" : "needs_consent";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Every config the watcher was given, newest last: a check in the browser can read them. */
const configs: GuardConfigPayload[] = [];
Object.assign(window, { focusboxGuardConfigs: configs });

const app = (name: string, bundleId = `com.example.${name.toLowerCase().replace(/\W/g, "")}`): AllowedApp => ({ name, bundleId });
const APPS = [app("Finder", "com.apple.finder"), app("Google Chrome", "com.google.Chrome"), app("Mail", "com.apple.mail"), app("Paper Writer"), app("Pixel Sketch"), app("Team Chat")];
const MORE = [app("Calendar", "com.apple.iCal"), app("Color Picker"), app("Invoice Maker"), app("Music", "com.apple.Music"), app("Notes", "com.apple.Notes"), app("Photo Library Organizer"), app("Spreadsheets"), app("Terminal", "com.apple.Terminal"), app("Video Calls")];

export const guardMock = {
  supported: () => params.get("guard") === "1",
  config: (c: GuardConfigPayload) => {
    configs.push(c);
  },
  apps: async (): Promise<AllowedApp[]> => {
    await wait(60);
    const which = params.get("apps");
    if (which === "0") return APPS.filter((a) => a.bundleId === "com.google.Chrome");
    return (which === "many" ? [...APPS, ...MORE] : APPS).slice().sort((a, b) => a.name.localeCompare(b.name));
  },
  automation: async (askFor?: string): Promise<AutomationTarget[]> => {
    await wait(askFor ? 700 : 40);
    if (askFor === "com.google.Chrome" && chrome === "needs_consent") chrome = tabs === "no" ? "denied" : "granted";
    return [
      { bundleId: "com.google.Chrome", name: "Google Chrome", purpose: "browser", status: chrome },
      { bundleId: "com.apple.Safari", name: "Safari", purpose: "browser", status: "not_running" },
    ];
  },
  /** System Settings: someone turns it on there and comes back. */
  openSettings: async () => {
    window.setTimeout(() => {
      chrome = "granted";
      window.dispatchEvent(new Event("focus"));
    }, 3000);
    return true;
  },
};
