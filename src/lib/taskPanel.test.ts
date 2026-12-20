import { expect, test } from "vitest";
import { fitPanel } from "./taskPanel";

test("dragged panel stays reachable after resizing", () => {
  expect(fitPanel(850, 550, 960, 600, 420, 540)).toEqual({ left: 540, top: 60 });
  expect(fitPanel(-80, -10, 320, 400, 420, 500)).toEqual({ left: 0, top: 0 });
  expect(fitPanel(60, 90, 1400, 900, 420, 600)).toEqual({ left: 60, top: 90 });
});
