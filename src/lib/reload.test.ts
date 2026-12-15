import { describe, expect, it } from "vitest";
import { isReloadKey } from "./reload";

const k = (key: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...m,
});

describe("reload shortcut", () => {
  it("Cmd+R and Ctrl+R, with or without Shift", () => {
    expect(isReloadKey(k("r", { metaKey: true }))).toBe(true);
    expect(isReloadKey(k("R", { metaKey: true }))).toBe(true); // Shift held
    expect(isReloadKey(k("r", { ctrlKey: true }))).toBe(true);
    expect(isReloadKey(k("R", { ctrlKey: true }))).toBe(true);
  });

  it("not plain R, not with Option, not other letters", () => {
    expect(isReloadKey(k("r"))).toBe(false);
    expect(isReloadKey(k("r", { metaKey: true, altKey: true }))).toBe(false);
    expect(isReloadKey(k("t", { metaKey: true }))).toBe(false);
  });
});
