import { describe, expect, it } from "vitest";

/**
 * Contract-level line arithmetic from PayNest v2.1 §7.2 and §7.3.
 * Amounts are paise; each line is rounded once using integer arithmetic.
 */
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
    const earnedBase = 2_000_000n;
    const approvedIncentive = 200_000n;
    const gross = earnedBase + approvedIncentive;
    expect(gross).toBe(2_200_000n);
  });

  it("subtracts LOP and fixed/rule deductions from gross, flooring net at zero", () => {
    const gross = 300_000n;
    const lop = 0n;
    const fixedDeduction = 500_000n;
    const ruleDeduction = 0n;
    const deductions = lop + fixedDeduction + ruleDeduction;
    const net = gross > deductions ? gross - deductions : 0n;
    const shortfall = deductions > gross ? deductions - gross : 0n;
    expect(net).toBe(0n);
    expect(shortfall).toBe(200_000n);
  });
});

describe("PayNest §7.3 worked example", () => {
  it("matches the stated ₹19,033.33 total from rounded payslip lines", () => {
    const baseEarned = 2_000_000n;
    const incentive = 200_000n;
    const lop = roundHalfUp(2_000_000n * 4n, 30n);
    const fixedDeduction = 20_000n;
    const lateMarksBeyondAllowance = 2n;
    const lateChargePerMark = 5_000n;
    const lateDeduction = lateMarksBeyondAllowance * lateChargePerMark;

    const gross = baseEarned + incentive;
    const deductions = lop + fixedDeduction + lateDeduction;
    expect(lop).toBe(266_667n);
    expect(lateDeduction).toBe(10_000n);
    expect(gross - deductions).toBe(1_903_333n);
  });
});
