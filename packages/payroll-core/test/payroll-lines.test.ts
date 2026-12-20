import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/golden-payroll.json";
import { calculatePayroll } from "../src/index.js";

function fixtureInput(id: string) {
  const fixture = fixtures.find((item) => item.id === id);
  if (!fixture || fixture.input === null) throw new Error(`Missing fixture ${id}`);
  return fixture.input;
}

describe("PayNest §7.2 payroll line calculations", () => {
  it("uses calendar days for LOP without multiplying a rounded daily rate", () => {
    const item = calculatePayroll(fixtureInput("T3"));
    expect(item.lopPaise).toBe(133_333);
  });

  it("includes approved incentives in gross earnings", () => {
    const item = calculatePayroll(fixtureInput("T5"));
    expect(item.grossEarningsPaise).toBe(2_200_000);
  });

  it("keeps pending and rejected incentives out of gross earnings", () => {
    const item = calculatePayroll(fixtureInput("T6"));
    expect(item.grossEarningsPaise).toBe(2_000_000);
  });

  it("calculates late-mark deduction only above the rule threshold", () => {
    const item = calculatePayroll(fixtureInput("T8"));
    expect(item.ruleDeductionsPaise).toBe(15_000);
  });

  it("matches every line of the §7.3 worked example", () => {
    const item = calculatePayroll(fixtureInput("T10"));
    const earnings = item.lines
      .filter((line) => line.kind === "earning")
      .map((line) => line.amountPaise)
      .sort((a, b) => a - b);
    const deductions = item.lines
      .filter((line) => line.kind === "deduction")
      .map((line) => line.amountPaise)
      .sort((a, b) => a - b);

    expect(earnings).toEqual([200_000, 2_000_000]);
    expect(deductions).toEqual([10_000, 20_000, 266_667]);
    expect(item.grossEarningsPaise).toBe(2_200_000);
    expect(item.totalDeductionsPaise).toBe(296_667);
    expect(item.netPayPaise).toBe(1_903_333);
  });

  it("keeps excess deductions as a flagged shortfall, not negative net pay", () => {
    const item = calculatePayroll(fixtureInput("T18"));
    expect(item.netPayPaise).toBe(0);
    expect(item.shortfallPaise).toBe(200_000);
  });

  it("uses 31 calendar days in the December fixture", () => {
    const item = calculatePayroll(fixtureInput("T22"));
    expect(item.lopPaise).toBe(225_806);
    expect(item.netPayPaise).toBe(774_194);
  });
});
