import { describe, expect, it } from "vitest";
import { timeOptions } from "./Dropdown";

describe("timeOptions", () => {
  it("offers the whole day in quarter hours", () => {
    const o = timeOptions("09:00");
    expect(o).toHaveLength(96);
    expect(o[0]).toEqual({ value: "00:00", label: "12:00 AM" });
    expect(o.find((x) => x.value === "13:45")?.label).toBe("1:45 PM");
  });
  it("keeps a time that isn't on a quarter hour, in order", () => {
    const o = timeOptions("08:50");
    expect(o).toHaveLength(97);
    const i = o.findIndex((x) => x.value === "08:50");
    expect([o[i - 1].value, o[i].label, o[i + 1].value]).toEqual(["08:45", "8:50 AM", "09:00"]);
  });
});
