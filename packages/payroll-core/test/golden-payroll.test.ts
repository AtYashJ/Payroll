import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/golden-payroll.json";
import { calculatePayroll } from "../src/index.js";

type EngineFixture = (typeof fixtures)[number];

const engineFixtures = fixtures.filter(
  (fixture): fixture is EngineFixture & { input: NonNullable<EngineFixture["input"]>; expected: NonNullable<EngineFixture["expected"]> } =>
    fixture.input !== null && fixture.expected !== null,
);

describe("PayNest v2.1 §7.4 golden payroll fixtures", () => {
  it("contains all 22 golden cases in order", () => {
    expect(fixtures).toHaveLength(22);
    expect(fixtures.map(({ id }) => id)).toEqual(
      Array.from({ length: 22 }, (_, index) => `T${index + 1}`),
    );
  });

  it.each(engineFixtures)("$id — $scenario", ({ input, expected }) => {
    const result = calculatePayroll(input);

    expect(result.netPayPaise).toBe(expected.netPayPaise);
    expect(result.unpaidDays).toBe(expected.unpaidDays);

    if ("lopPaise" in expected) {
      expect(result.lopPaise).toBe(expected.lopPaise);
    }
    if ("shortfallPaise" in expected) {
      expect(result.shortfallPaise).toBe(expected.shortfallPaise);
    }
    for (const code of expected.exceptions ?? []) {
      expect(result.exceptions.map((item) => item.code)).toContain(code);
    }

    // The returned payslip lines are the source of totals; no hidden total-only
    // arithmetic is allowed.
    const earningLines = result.lines
      .filter((line) => line.kind === "earning")
      .reduce((sum, line) => sum + line.amountPaise, 0);
    const deductionLines = result.lines
      .filter((line) => line.kind === "deduction")
      .reduce((sum, line) => sum + line.amountPaise, 0);

    expect(earningLines).toBe(result.grossEarningsPaise);
    expect(deductionLines).toBe(result.totalDeductionsPaise);
    expect(result.netPayPaise).toBe(
      Math.max(0, result.grossEarningsPaise - result.totalDeductionsPaise),
    );
  });

  it("T19 supplies one stored incentive after duplicate-key submission", () => {
    const t19 = fixtures.find(({ id }) => id === "T19");
    expect(t19?.idempotencySubmissions).toEqual({
      idempotencyKey: "T19-incentive",
      submissionCount: 2,
      expectedStoredEntries: 1,
    });
    expect(t19?.input?.manualEntries).toHaveLength(1);
  });

  it.todo(
    "T21 — API/state-machine test: reject edit or recalculation after finalization with HTTP 409 and post a correction as a next-month adjustment",
  );
});
