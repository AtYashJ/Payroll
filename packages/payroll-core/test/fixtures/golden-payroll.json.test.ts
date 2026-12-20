import { describe, expect, it } from "vitest";
import fixtures from "./golden-payroll.json";

describe("shared §7.4 golden fixture catalogue", () => {
  it("contains T1 through T22 in order", () => {
    expect(fixtures).toHaveLength(22);
    expect(fixtures.map((fixture) => fixture.id)).toEqual(
      Array.from({ length: 22 }, (_, index) => `T${index + 1}`),
    );
  });

  it("provides a complete daily calendar for every engine fixture", () => {
    for (const fixture of fixtures) {
      if (fixture.input === null) continue;
      const { period, days } = fixture.input;
      const expectedDays = new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
      expect(days).toHaveLength(expectedDays);
      expect(days[0].date).toBe(
        `${period.year}-${String(period.month).padStart(2, "0")}-01`,
      );
      expect(days[days.length - 1].date).toBe(
        `${period.year}-${String(period.month).padStart(2, "0")}-${String(expectedDays).padStart(2, "0")}`,
      );
    }
  });

  it("stores monetary expectations as safe integer paise", () => {
    for (const fixture of fixtures) {
      if (fixture.expected === null) continue;
      expect(Number.isSafeInteger(fixture.expected.netPayPaise)).toBe(true);
      if ("shortfallPaise" in fixture.expected) {
        expect(Number.isSafeInteger(fixture.expected.shortfallPaise)).toBe(true);
      }
      if ("lopPaise" in fixture.expected) {
        expect(Number.isSafeInteger(fixture.expected.lopPaise)).toBe(true);
      }
    }
  });

  it("keeps lifecycle-only T21 outside the pure calculation input", () => {
    const t21 = fixtures.find((fixture) => fixture.id === "T21");
    expect(t21?.input).toBeNull();
    expect(t21 && "lifecycle" in t21 ? t21.lifecycle.httpStatus : undefined).toBe(409);
  });
});
