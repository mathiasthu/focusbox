import { isDemo } from "./demo";

export type AccentId =
  | "clay"
  | "blue"
  | "red"
  | "teal"
  | "gold"
  | "indigo"
  | "graphite"
  | "sage"
  | "moss"
  | "dusk"
  | "plum"
  | "sand";

const KEY = "focusbox-accent";

export interface AccentOption {
  id: AccentId;
  label: string;
  /** Representative dot color for the picker (the light-mode accent). */
  swatch: string;
}

export const ACCENTS: AccentOption[] = [
  { id: "clay", label: "Clay", swatch: "#bf5a2f" },
  { id: "red", label: "Rosewood", swatch: "#9c4a52" },
  { id: "plum", label: "Plum", swatch: "#7a5070" },
  { id: "blue", label: "Slate", swatch: "#4a6d99" },
  { id: "dusk", label: "Dusk", swatch: "#5a6c80" },
  { id: "teal", label: "Teal", swatch: "#3f7d78" },
  { id: "sage", label: "Sage", swatch: "#5c7657" },
  { id: "moss", label: "Moss", swatch: "#69703f" },
  { id: "gold", label: "Ochre", swatch: "#96721f" },
  { id: "sand", label: "Sand", swatch: "#86694a" },
  { id: "indigo", label: "Indigo", swatch: "#5b5a94" },
  { id: "graphite", label: "Graphite", swatch: "#5b6068" },
];

const IDS: AccentId[] = [
  "clay",
  "red",
  "blue",
  "teal",
  "gold",
  "indigo",
  "graphite",
  "sage",
  "moss",
  "dusk",
  "plum",
  "sand",
];

function isAccent(v: string | null): v is AccentId {
  return v !== null && (IDS as string[]).includes(v);
}

export function getStoredAccent(): AccentId {
  if (isDemo()) return "clay";
  const v = localStorage.getItem(KEY);
  return isAccent(v) ? v : "clay";
}

export function storeAccent(id: AccentId): void {
  if (isDemo()) return;
  localStorage.setItem(KEY, id);
}

/** Set the data-accent attribute the CSS reacts to. */
export function applyAccent(id: AccentId): void {
  document.documentElement.dataset.accent = id;
}
