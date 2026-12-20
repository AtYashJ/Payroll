import { describe, expect, it } from "vitest";
import fixtures from "./golden-payroll.json";

describe("shared §7.4 golden fixture catalogue", () => {
  it("contains T1 through T22 in order", () => {
    expect(fixtures).toHaveLength(22);
    expect(fixtures.map((fixture) => fixture.id)).toEqual(
      Array.from({ length: 22 }, (_, index) => `T${index + 1}`),
    );
  });

  it("stores all specified currency expectations as safe integer paise", () => {
    for (const fixture of fixtures) {
      if ("expectedNetPaise" in fixture) {
        expect(Number.isSafeInteger(fixture.expectedNetPaise)).toBe(true);
      }
      if ("expectedShortfallPaise" in fixture) {
        expect(Number.isSafeInteger(fixture.expectedShortfallPaise)).toBe(true);
      }
      if ("expectedLopPaise" in fixture) {
        expect(Number.isSafeInteger(fixture.expectedLopPaise)).toBe(true);
      }
    }
  });
});
