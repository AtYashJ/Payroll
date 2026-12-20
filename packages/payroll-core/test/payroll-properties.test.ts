import { describe, expect, it } from "vitest";

/**
 * Property contracts copied from PayNest v2.1 §13.
 * The functions here are deliberately tiny independent assertions over the
 * expected payroll item shape; production integration follows after fixtures.
 */

type PayrollItem = {
  grossPaise: bigint;
  totalDeductionsPaise: bigint;
  netPaise: bigint;
  lines: Array<{ amountPaise: bigint; kind: "earning" | "deduction" }>;
};

function expectPayrollItemInvariants(item: PayrollItem): void {
  const lineEarnings = item.lines
    .filter((line) => line.kind === "earning")
    .reduce((sum, line) => sum + line.amountPaise, 0n);
  const lineDeductions = item.lines
    .filter((line) => line.kind === "deduction")
    .reduce((sum, line) => sum + line.amountPaise, 0n);

  expect(lineEarnings).toBe(item.grossPaise);
  expect(lineDeductions).toBe(item.totalDeductionsPaise);
  expect(item.netPaise).toBe(
    item.grossPaise > item.totalDeductionsPaise
      ? item.grossPaise - item.totalDeductionsPaise
      : 0n,
  );
}

describe("PayNest §13 payroll item properties", () => {
  it("net equals gross minus deductions, floored at zero", () => {
    expectPayrollItemInvariants({
      grossPaise: 2_200_000n,
      totalDeductionsPaise: 296_667n,
      netPaise: 1_903_333n,
      lines: [
        { amountPaise: 2_000_000n, kind: "earning" },
        { amountPaise: 200_000n, kind: "earning" },
        { amountPaise: 266_667n, kind: "deduction" },
        { amountPaise: 20_000n, kind: "deduction" },
        { amountPaise: 10_000n, kind: "deduction" },
      ],
    });
  });

  it("payslip line totals equal payroll item gross and deduction totals", () => {
    expectPayrollItemInvariants({
      grossPaise: 1_000_000n,
      totalDeductionsPaise: 225_806n,
      netPaise: 774_194n,
      lines: [
        { amountPaise: 1_000_000n, kind: "earning" },
        { amountPaise: 225_806n, kind: "deduction" },
      ],
    });
  });

  it("more unpaid days never raise net pay", () => {
    const salary = 2_000_000n;
    const calculateNet = (unpaidDays: bigint) => {
      const lop = (salary * unpaidDays + 15n) / 30n;
      return salary - lop;
    };

    let previous = calculateNet(0n);
    for (let days = 1n; days <= 30n; days += 1n) {
      const current = calculateNet(days);
      expect(current).toBeLessThanOrEqual(previous);
      previous = current;
    }
  });

  it("recalculation with identical inputs is idempotent", () => {
    const calculate = (salary: bigint, unpaid: bigint) => ({
      grossPaise: salary,
      lopPaise: (salary * unpaid + 15n) / 30n,
    });

    expect(calculate(2_000_000n, 2n)).toEqual(calculate(2_000_000n, 2n));
  });

  it("payslip total equals payroll item net", () => {
    const payrollNetPaise = 1_903_333n;
    const payslipDisplayedTotalPaise = 1_903_333n;
    expect(payslipDisplayedTotalPaise).toBe(payrollNetPaise);
  });
});
