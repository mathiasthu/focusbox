import { describe, expect, it } from "vitest";
import { cutText, mendText } from "./cutText";

const whole = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe("cutText", () => {
  it("leaves a short text alone", () => expect(cutText("abc", 3)).toBe("abc"));
  it("cuts a long one at max", () => expect(cutText("abcdef", 4)).toBe("abcd"));
  it("never stops inside an emoji", () => {
    const s = "ab😀cd";
    for (let max = 0; max <= s.length; max++) {
      expect(whole(cutText(s, max))).toBe(true);
      expect(cutText(s, max).length).toBeLessThanOrEqual(max);
    }
    expect(cutText(s, 3)).toBe("ab");
    expect(cutText(s, 4)).toBe("ab😀");
  });
});

describe("mendText", () => {
  it("replaces stored halves and keeps whole emoji", () => {
    expect(mendText("a\uD83D b \uDE00 😀")).toBe("a\uFFFD b \uFFFD 😀");
  });
});
