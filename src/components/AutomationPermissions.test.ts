// The button that asks macOS for the browser's tabs: the question itself, or System Settings.
import "../lib/testDomShim";
import { beforeEach, expect, it, vi } from "vitest";
import type { AutomationStatus, AutomationTarget } from "../lib/focusGuard";

const opened = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../lib/focusGuard", async (real) => ({ ...(await real<typeof import("../lib/focusGuard")>()), openAutomationSettings: opened }));
import { fixAutomation } from "./AutomationPermissions";

const chrome = (status: AutomationStatus): AutomationTarget => ({ bundleId: "com.google.Chrome", name: "Google Chrome", purpose: "browser", status });
beforeEach(() => opened.mockClear());

it.each(["granted", "denied"] as const)("the question is the end of it, also when the answer is %s", async (answer) => {
  const ask = vi.fn(async () => [chrome(answer)]);
  await fixAutomation(chrome("needs_consent"), ask);
  expect(ask).toHaveBeenCalledWith("com.google.Chrome");
  expect(opened).not.toHaveBeenCalled();
});

it("System Settings opens when it was off before, or when macOS gave no answer", async () => {
  const ask = vi.fn(async () => []);
  await fixAutomation(chrome("denied"), ask);
  expect(ask).not.toHaveBeenCalled();
  expect(opened).toHaveBeenCalledTimes(1);
  await fixAutomation(chrome("needs_consent"), ask);
  expect(opened).toHaveBeenCalledTimes(2);
});
