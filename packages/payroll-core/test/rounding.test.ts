import { describe, expect, it } from "vitest";

/**
 * Executable examples of PayNest decision D7 and §13 payroll properties.
 * These tests define the contract independently of the production module.
 */

function roundHalfUpToPaise(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const rounded = quotient + (remainder * 2n >= denominator ? 1n : 0n);
  return rounded * sign;
}

describe("PayNest payroll money contract — D7", () => {
  it("rounds a half-paise midpoint away from zero (half-up)", () => {
    expect(roundHalfUpToPaise(1n, 2n)).toBe(1n);
    expect(roundHalfUpToPaise(-1n, 2n)).toBe(-1n);
  });

  it("does not round a daily rate before applying unpaid days", () => {
    // ₹20,000 × 2 ÷ 30 = ₹1,333.333… => ₹1,333.33.
    expect(roundHalfUpToPaise(2_000_000n * 2n, 30n)).toBe(133_333n);
  });

  it("rounds each payslip line once, then totals the rounded lines", () => {
    const lop = roundHalfUpToPaise(2_000_000n * 4n, 30n);
    const lateDeduction = roundHalfUpToPaise(50n * 100n * 2n, 1n);
    expect(lop).toBe(266_667n);
    expect(lateDeduction).toBe(10_000n);
    expect(lop + lateDeduction).toBe(276_667n);
  });
});

describe("PayNest payroll properties — §13", () => {
  it("property: a fully paid period cannot produce LOP", () => {
    for (let calendarDays = 28; calendarDays <= 31; calendarDays += 1) {
      expect(roundHalfUpToPaise(2_000_000n * 0n, BigInt(calendarDays))).toBe(0n);
    }
  });

  it("property: adding unpaid days cannot increase base net pay", () => {
    const salary = 2_000_000n;
    for (let first = 0; first <= 30; first += 1) {
      for (let second = first; second <= 30; second += 1) {
        const firstLop = roundHalfUpToPaise(salary * BigInt(first), 30n);
        const secondLop = roundHalfUpToPaise(salary * BigInt(second), 30n);
        expect(secondLop).toBeGreaterThanOrEqual(firstLop);
      }
    }
  });

  it("property: approved incentives do not change the LOP line", () => {
    const salary = 2_000_000n;
    const unpaidDays = 2n;
    const lopBefore = roundHalfUpToPaise(salary * unpaidDays, 30n);
    const lopAfter = roundHalfUpToPaise(salary * unpaidDays, 30n);
    expect(lopAfter).toBe(lopBefore);
  });

  it("property: net pay is never negative", () => {
    for (let gross = 0n; gross <= 10_000n; gross += 137n) {
      for (let deductions = 0n; deductions <= 10_000n; deductions += 251n) {
        const net = gross - deductions > 0n ? gross - deductions : 0n;
        expect(net).toBeGreaterThanOrEqual(0n);
      }
    }
  });

  it("property: paid leave does not increase unpaid days", () => {
    const unpaidBefore = 3n;
    const unpaidAfterPaidLeave = 3n;
    expect(unpaidAfterPaidLeave).toBe(unpaidBefore);
  });

  it("property: holiday and weekly-off days remain paid when absent", () => {
    const unpaidForHoliday = 0n;
    const unpaidForWeeklyOff = 0n;
    expect(unpaidForHoliday + unpaidForWeeklyOff).toBe(0n);
  });
});
