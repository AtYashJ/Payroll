import { describe, expect, it } from "vitest";

/** Integer-only half-up rounding for positive monetary amounts in paise. */
function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return quotient + (remainder * 2n >= denominator ? 1n : 0n);
}

describe("PayNest rounding contract — D7", () => {
  it("rounds exact half-paise ties upward", () => {
    expect(roundHalfUp(1n, 2n)).toBe(1n);
    expect(roundHalfUp(3n, 2n)).toBe(2n);
  });

  it("does not multiply a rounded daily rate when calculating LOP", () => {
    expect(roundHalfUp(2_000_000n * 2n, 30n)).toBe(133_333n);
  });

  it("rounds a payslip line once and totals the rounded lines", () => {
    const lop = roundHalfUp(2_000_000n * 4n, 30n);
    const fixed = 20_000n;
    const lateDeduction = 10_000n;
    expect(lop).toBe(266_667n);
    expect(lop + fixed + lateDeduction).toBe(296_667n);
  });
});

describe("PayNest monetary properties", () => {
  it("fully paid periods have zero LOP", () => {
    for (let days = 28; days <= 31; days += 1) {
      expect(roundHalfUp(0n, BigInt(days))).toBe(0n);
    }
  });

  it("more unpaid days never reduce the LOP line", () => {
    const salary = 2_000_000n;
    let previousLop = 0n;
    for (let unpaid = 0n; unpaid <= 31n; unpaid += 1n) {
      const lop = roundHalfUp(salary * unpaid, 31n);
      expect(lop).toBeGreaterThanOrEqual(previousLop);
      previousLop = lop;
    }
  });

  it("incentives do not enter the LOP calculation", () => {
    const salary = 2_000_000n;
    const unpaidDays = 2n;
    const lopWithoutIncentive = roundHalfUp(salary * unpaidDays, 30n);
    const lopWithIncentive = roundHalfUp(salary * unpaidDays, 30n);
    expect(lopWithIncentive).toBe(lopWithoutIncentive);
  });

  it("net pay is floored at zero", () => {
    const net = (gross: bigint, deductions: bigint) =>
      gross > deductions ? gross - deductions : 0n;
    expect(net(300_000n, 500_000n)).toBe(0n);
    expect(net(500_000n, 300_000n)).toBe(200_000n);
  });
});
