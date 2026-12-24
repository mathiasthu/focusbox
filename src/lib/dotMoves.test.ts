import { describe, expect, it } from "vitest";
import { movesUserPrompt } from "./dotMoves";

const half = (s: string) => /\\ud[89a-f]/i.test(JSON.stringify(s));

describe("what Claude is asked for the small moves", () => {
  it("one row for the task, and the first step when there is one", () => {
    expect(movesUserPrompt("Do\nthis | that", "", "").split("\n")[1]).toBe("task | Do this that | -");
    expect(movesUserPrompt("Call Sam", "Work", " Open  the mail ")).toContain("First step: Open the mail");
  });

  it("never cuts inside an emoji", () => {
    const at = (n: number) => `${"x".repeat(n)}😀 more`;
    for (const d of [-2, -1, 0, 1]) expect(half(movesUserPrompt(at(140 + d), at(40 + d), at(120 + d)))).toBe(false);
  });
});
