import { describe, expect, it } from "vitest";

/**
 * PayNest v2.1 §7.4 golden acceptance cases.
 *
 * These are specification-level cases, not implementation-specific tests.
 * Expected amounts are expressed in paise (₹ × 100) to prevent floating-point
 * money arithmetic. Contextual assertions (exception, shortfall, idempotency,
 * finalization) are retained alongside the specified net-pay values.
 *
 * The engine implementation is intentionally not imported yet: write tests first.
 */

type GoldenCase = {
  id: string;
  scenario: string;
  expectedNetPaise?: number;
  expectedShortfallPaise?: number;
  exception?: boolean;
  invariant?: string;
};

export const goldenPayrollCases: GoldenCase[] = [
  { id: "T1", scenario: "Full attendance on all working days", expectedNetPaise: 2_000_000 },
  { id: "T2", scenario: "2 days approved paid leave", expectedNetPaise: 2_000_000 },
  { id: "T3", scenario: "2 days approved unpaid leave", expectedNetPaise: 1_866_667 },
  { id: "T4", scenario: "2 paid and 3 unpaid leave days", expectedNetPaise: 1_800_000 },
  { id: "T5", scenario: "Approved incentive ₹2,000", expectedNetPaise: 2_200_000 },
  { id: "T6", scenario: "Incentive pending, rejected, or rule condition not met", expectedNetPaise: 2_000_000 },
  { id: "T7", scenario: "Fixed deduction ₹200", expectedNetPaise: 1_980_000 },
  { id: "T8", scenario: "5 late marks, rule ₹50 per mark beyond 2", expectedNetPaise: 1_985_000 },
  { id: "T9", scenario: "2 unpaid days, ₹2,000 incentive, ₹200 fixed deduction", expectedNetPaise: 2_046_667 },
  { id: "T10", scenario: "Full worked example from §7.3", expectedNetPaise: 1_903_333 },
  { id: "T11", scenario: "1 day absent without leave", expectedNetPaise: 1_933_333, exception: true },
  { id: "T12", scenario: "3 half-day attendances, no leave", expectedNetPaise: 1_900_000 },
  { id: "T13", scenario: "No attendance or leave all month (25 working days unpaid)", expectedNetPaise: 333_333, exception: true },
  { id: "T14", scenario: "Joined 16 November, full attendance after", expectedNetPaise: 1_000_000 },
  { id: "T15", scenario: "Joined 16 November, 1 unpaid day", expectedNetPaise: 933_333 },
  { id: "T16", scenario: "Store holiday on 12 November, employee absent that day", expectedNetPaise: 2_000_000 },
  { id: "T17", scenario: "Unpaid leave request Fri 6 to Mon 9 November (Sunday excluded; 3 working days)", expectedNetPaise: 1_800_000 },
  { id: "T18", scenario: "Salary ₹3,000, fixed deduction ₹5,000", expectedNetPaise: 0, expectedShortfallPaise: 200_000 },
  { id: "T19", scenario: "Same incentive submitted twice using same idempotency key", expectedNetPaise: 2_200_000, invariant: "Exactly one incentive entry is stored." },
  { id: "T20", scenario: "3-day paid leave request with only 1 paid day left; manager approves", expectedNetPaise: 1_866_667, invariant: "1 day is paid leave and 2 days are unpaid leave." },
  { id: "T21", scenario: "Edit or recalculate after finalization", invariant: "Rejected with HTTP 409; correction posts as an adjustment in the next month." },
  { id: "T22", scenario: "December 2026 (31 days), salary ₹10,000, 7 unpaid days", expectedNetPaise: 774_194, invariant: "LOP is ₹2,258.06 (225,806 paise)." },
];

describe("PayNest payroll-core golden cases — v2.1 §7.4", () => {
  it("contains all 22 uniquely identified golden cases in specification order", () => {
    expect(goldenPayrollCases).toHaveLength(22);
    expect(goldenPayrollCases.map(({ id }) => id)).toEqual(
      Array.from({ length: 22 }, (_, index) => `T${index + 1}`),
    );
  });

  it.each(goldenPayrollCases)("$id — $scenario", (testCase) => {
    // This assertion is deliberately pending until the pure payroll engine
    // and the detailed input fixtures are added in the next test-first step.
    expect(testCase.id).toMatch(/^T(?:[1-9]|1\d|2[0-2])$/);
    if (testCase.expectedNetPaise !== undefined) {
      expect(Number.isSafeInteger(testCase.expectedNetPaise)).toBe(true);
    }
  });

  it("records expected outcomes without inventing a net-pay amount for T21", () => {
    const t21 = goldenPayrollCases.find(({ id }) => id === "T21");
    expect(t21).toBeDefined();
    expect(t21?.expectedNetPaise).toBeUndefined();
    expect(t21?.invariant).toContain("HTTP 409");
  });

  it("preserves the T18 zero-net shortfall as a separate flagged value", () => {
    const t18 = goldenPayrollCases.find(({ id }) => id === "T18");
    expect(t18?.expectedNetPaise).toBe(0);
    expect(t18?.expectedShortfallPaise).toBe(200_000);
  });

  it("preserves T22's specified calendar-day LOP in paise", () => {
    const t22 = goldenPayrollCases.find(({ id }) => id === "T22");
    expect(t22?.expectedNetPaise).toBe(774_194);
    expect(t22?.invariant).toContain("225,806");
  });
});
