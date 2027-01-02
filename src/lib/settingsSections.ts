// The Settings dialog is a list of sections on the left and one section's options on the
// right. This file only decides WHICH sections exist for the current build, so the rule
// is testable without rendering anything.

export const SETTINGS_SECTIONS = [
  { id: "general", label: "General" },
  { id: "today", label: "Today" },
  { id: "timer", label: "Timer" },
  { id: "guard", label: "Focus guard" },
  { id: "connections", label: "Connections" },
  { id: "account", label: "Account and plan" },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export interface SectionFlags {
  /** The Today view exists in this build (desktop app; false in the web app). */
  todayAvailable: boolean;
  /** The Rust side reports it can watch other apps (macOS desktop). */
  guardAvailable: boolean;
  demo: boolean;
  /** The compact phone view has no timer. */
  mobileWeb?: boolean;
}

/** Sections to show, in order. Today and Connections need the Today view; Account is hidden in the demo. */
export function visibleSections({ todayAvailable, guardAvailable, demo, mobileWeb }: SectionFlags): SettingsSectionId[] {
  const today = todayAvailable && !demo;
  return SETTINGS_SECTIONS.map((s) => s.id).filter((id) => {
    if (id === "today" || id === "connections") return today;
    if (id === "timer") return !mobileWeb;
    if (id === "guard") return guardAvailable;
    if (id === "account") return !demo;
    return true;
  });
}

/** The section to show: the wanted one if it exists here, otherwise General. */
export function resolveSection(wanted: SettingsSectionId | undefined, visible: SettingsSectionId[]): SettingsSectionId {
  return wanted && visible.includes(wanted) ? wanted : "general";
}
