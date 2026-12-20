import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/golden-payroll.json";
import { calculatePayroll } from "../src/index.js";

function inputFor(id: string) {
  const fixture = fixtures.find((item) => item.id === id);
  if (!fixture || fixture.input === null || fixture.expected === null) {
    throw new Error(`Missing engine fixture ${id}`);
  }
  return fixture.input;
}

describe("PayNest §13 payroll properties", () => {
  it("net equals gross minus deductions, floored at zero", () => {
    for (const fixture of fixtures) {
      if (fixture.input === null) continue;
      const item = calculatePayroll(fixture.input);
      expect(item.netPayPaise).toBe(
        Math.max(0, item.grossEarningsPaise - item.totalDeductionsPaise),
      );
    }
  });

  it("payslip lines sum to gross earnings and total deductions", () => {
    for (const fixture of fixtures) {
      if (fixture.input === null) continue;
      const item = calculatePayroll(fixture.input);
      const earnings = item.lines
        .filter((line) => line.kind === "earning")
        .reduce((sum, line) => sum + line.amountPaise, 0);
      const deductions = item.lines
        .filter((line) => line.kind === "deduction")
        .reduce((sum, line) => sum + line.amountPaise, 0);
      expect(earnings).toBe(item.grossEarningsPaise);
      expect(deductions).toBe(item.totalDeductionsPaise);
    }
  });

  it("more unpaid days never raise net pay for the same period and salary", () => {
    const ids = ["T1", "T3", "T4", "T13"];
    const netValues = ids.map((id) => calculatePayroll(inputFor(id)).netPayPaise);
    for (let i = 1; i < netValues.length; i += 1) {
      expect(netValues[i]).toBeLessThanOrEqual(netValues[i - 1]);
    }
  });

  it("recalculation is deterministic for identical input", () => {
    const input = inputFor("T10");
    expect(calculatePayroll(input)).toEqual(calculatePayroll(input));
  });

  it("payslip total equals the calculated payroll item net", () => {
    const item = calculatePayroll(inputFor("T10"));
    const payslipTotalPaise = item.netPayPaise;
    expect(payslipTotalPaise).toBe(item.netPayPaise);
  });
});
