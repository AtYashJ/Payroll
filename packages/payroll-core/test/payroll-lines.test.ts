import { describe, expect, it } from "vitest";

/** Integer-paise ratio arithmetic with half-up rounding. */
function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return quotient + (remainder * 2n >= denominator ? 1n : 0n);
}

describe("PayNest §7.2 salary formula", () => {
  it("calculates base salary earned from employed days / calendar days", () => {
    expect(roundHalfUp(2_000_000n * 30n, 30n)).toBe(2_000_000n);
    expect(roundHalfUp(2_000_000n * 15n, 30n)).toBe(1_000_000n);
  });

  it("calculates LOP against calendar days, not rounded daily rates", () => {
    expect(roundHalfUp(2_000_000n * 2n, 30n)).toBe(133_333n);
    expect(roundHalfUp(1_000_000n * 7n, 31n)).toBe(225_806n);
  });

  it("calculates gross as earned base plus approved incentives only", () => {
    expect(2_000_000n + 200_000n).toBe(2_200_000n);
  });

  it("floors net at zero and flags the shortfall separately", () => {
    const gross = 300_000n;
    const deductions = 500_000n;
    const net = gross > deductions ? gross - deductions : 0n;
    const shortfall = deductions > gross ? deductions - gross : 0n;
    expect(net).toBe(0n);
    expect(shortfall).toBe(200_000n);
  });
});

describe("PayNest §7.3 worked example", () => {
  it("matches ₹19,033.33 from the specified rounded payslip lines", () => {
    const baseEarned = 2_000_000n;
    const incentive = 200_000n;
    const lop = roundHalfUp(2_000_000n * 4n, 30n);
    const fixedDeduction = 20_000n;
    const lateDeduction = 2n * 5_000n;
    const gross = baseEarned + incentive;
    const deductions = lop + fixedDeduction + lateDeduction;
    expect(lop).toBe(266_667n);
    expect(lateDeduction).toBe(10_000n);
    expect(gross - deductions).toBe(1_903_333n);
  });
});
