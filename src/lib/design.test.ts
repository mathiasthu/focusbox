import { afterEach, describe, expect, it, vi } from "vitest";
import { storeDesign, storedDesign } from "./design";

afterEach(() => vi.unstubAllGlobals());

function device(kept = new Map<string, string>()) {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  });
}

describe("which Focusbox opens", () => {
  it("the new one, when nothing was picked", () => {
    device();
    expect(storedDesign()).toBe("dot");
  });

  it("the one that was picked", () => {
    device();
    storeDesign("classic");
    expect(storedDesign()).toBe("classic");
    storeDesign("dot");
    expect(storedDesign()).toBe("dot");
  });

  it("the new one, when the storage is blocked", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(storedDesign()).toBe("dot");
  });

  it("the classic one on the demo page", () => {
    device();
    vi.stubGlobal("window", { location: { pathname: "/demo", search: "" } });
    expect(storedDesign()).toBe("classic");
  });
});
