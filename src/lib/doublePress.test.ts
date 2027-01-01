import { afterEach, expect, it, vi } from "vitest";
import { DOUBLE_MS, isSecondHalf } from "./doublePress";

afterEach(() => vi.restoreAllMocks());

it("ignores the second half of a double press, and nothing later", () => {
  const now = vi.spyOn(performance, "now");
  now.mockReturnValue(1000 + DOUBLE_MS - 1);
  expect(isSecondHalf(1000)).toBe(true);
  now.mockReturnValue(1000 + DOUBLE_MS);
  expect(isSecondHalf(1000)).toBe(false);
  expect(isSecondHalf(-Infinity)).toBe(false);
});
