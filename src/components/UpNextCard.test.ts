import { describe, expect, it } from "vitest";
import { cleanReason } from "./UpNextCard";

describe("Up next row reasons", () => {
  it("drop the priority and 'Due today', which the ring and the card already show", () => {
    expect(cleanReason("P2 · Makes money (Luxvps) · 45 min · Due today")).toBe("Makes money (Luxvps) · 45 min");
    expect(cleanReason("Sam is waiting on it · P2 · 1 day overdue · 5 min")).toBe("Sam is waiting on it · 1 day overdue · 5 min");
    expect(cleanReason("Deadline today · Someone is waiting")).toBe("Deadline today · Someone is waiting");
    expect(cleanReason("P1 · Due today")).toBe("");
  });
});
