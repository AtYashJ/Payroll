import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/golden-payroll.json";
import { calculatePayroll } from "../src/index.js";

const byId = (id: string) => {
  const fixture = fixtures.find((item) => item.id === id);
  if (!fixture || fixture.input === null || fixture.expected === null) {
    throw new Error(`Missing engine fixture ${id}`);
  }
  return fixture;
};

describe("PayNest v2.1 §7.4 golden payroll fixtures", () => {
  it("contains all 22 golden cases in specification order", () => {
    expect(fixtures).toHaveLength(22);
    expect(fixtures.map(({ id }) => id)).toEqual(
      Array.from({ length: 22 }, (_, index) => `T${index + 1}`),
    );
  });

  for (const fixture of fixtures) {
    if (fixture.input === null || fixture.expected === null) continue;

    it(`${fixture.id} — ${fixture.scenario}`, () => {
      const result = calculatePayroll(fixture.input);
      const expected = fixture.expected;

      expect(result.netPayPaise).toBe(expected.netPayPaise);
      expect(result.unpaidDays).toBe(expected.unpaidDays);

      if ("lopPaise" in expected) {
        expect(result.lopPaise).toBe(expected.lopPaise);
      }
      if ("shortfallPaise" in expected) {
        expect(result.shortfallPaise).toBe(expected.shortfallPaise);
      }
      const expectedExceptions = "exceptions" in expected ? expected.exceptions ?? [] : [];
      for (const code of expectedExceptions) {
        expect(result.exceptions.map((item) => item.code)).toContain(code);
      }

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
  }

  it("T19 has one stored entry after two submissions with the same idempotency key", () => {
    const t19 = byId("T19");
    expect("idempotencySubmissions" in t19).toBe(true);
    if ("idempotencySubmissions" in t19) {
      expect(t19.idempotencySubmissions).toEqual({
        idempotencyKey: "T19-incentive",
        submissionCount: 2,
        expectedStoredEntries: 1,
      });
    }
    if (t19.input === null || !("manualEntries" in t19.input)) {
      throw new Error("T19 must provide the single stored manual entry");
    }
    expect(t19.input.manualEntries).toHaveLength(1);
    expect(calculatePayroll(t19.input).netPayPaise).toBe(2_200_000);
  });

  it("paid leave does not reduce pay (T1 versus T2)", () => {
    expect(calculatePayroll(byId("T2").input).netPayPaise).toBe(
      calculatePayroll(byId("T1").input).netPayPaise,
    );
  });

  it("an absent holiday does not create LOP (T1 versus T16)", () => {
    const ordinary = calculatePayroll(byId("T1").input);
    const holiday = calculatePayroll(byId("T16").input);
    expect(holiday.lopPaise).toBe(ordinary.lopPaise);
    expect(holiday.netPayPaise).toBe(ordinary.netPayPaise);
  });

  it("an approved incentive does not change LOP (T1 versus T5)", () => {
    expect(calculatePayroll(byId("T5").input).lopPaise).toBe(
      calculatePayroll(byId("T1").input).lopPaise,
    );
  });

  it("more unpaid days never raise net pay for the same monthly salary and period", () => {
    const net = ["T1", "T3", "T4", "T13"].map((id) =>
      calculatePayroll(byId(id).input).netPayPaise,
    );
    for (let index = 1; index < net.length; index += 1) {
      expect(net[index]).toBeLessThanOrEqual(net[index - 1]);
    }
  });

  it("recalculation with identical input is deterministic", () => {
    const input = byId("T10").input;
    expect(calculatePayroll(input)).toEqual(calculatePayroll(input));
  });

  it.todo("T19 — API/persistence test: a second submission with the same idempotency key is rejected and only one entry is stored");

  it("T21 belongs to the payroll lifecycle/API suite, not the pure calculation engine", () => {
    const t21 = fixtures.find(({ id }) => id === "T21");
    expect(t21).toBeDefined();
    if (t21 && "lifecycle" in t21) {
      expect(t21.lifecycle).toEqual({
        finalized: true,
        mutationRejected: true,
        httpStatus: 409,
        correction: "adjustment in next month",
      });
    }
    expect(t21?.input).toBeNull();
  });

  it.todo("T21 — API/state-machine test: edits and recalculation after finalization return HTTP 409; corrections post as next-month adjustments");
});
