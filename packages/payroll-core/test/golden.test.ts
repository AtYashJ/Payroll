import { describe, expect, it } from 'vitest';
import { calculatePayroll } from '../src/calculate.js';
import { paiseToRupees } from '../src/money.js';
import { buildInput, fixtures } from './fixtureLoader.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
describe('golden fixtures T1-T22', () => {
  for (const fx of fixtures) {
    if (fx.layer === 'database') {
      it.skip(`${fx.id}: ${fx.title} (database layer, tested in the schema tests)`, () => {});
      continue;
    }
    it(`${fx.id}: ${fx.title}`, () => {
      const r = calculatePayroll(buildInput(fx));
      const e = fx.expected;

      expect(paiseToRupees(r.netPaise)).toBe(e.netRupees);
      if (e.unpaidDays !== undefined) expect(r.unpaidDays).toBe(e.unpaidDays);
      if (e.paidLeaveDays !== undefined) expect(r.paidLeaveDays).toBe(e.paidLeaveDays);
      if (e.daysNotEmployed !== undefined) expect(r.daysNotEmployed).toBe(e.daysNotEmployed);
      if (e.lateMarks !== undefined) expect(r.lateMarks).toBe(e.lateMarks);
      if (e.grossRupees) expect(paiseToRupees(r.grossPaise)).toBe(e.grossRupees);
      if (e.deductionsRupees) expect(paiseToRupees(r.deductionsTotalPaise)).toBe(e.deductionsRupees);
      if (e.shortfallRupees) expect(paiseToRupees(r.shortfallPaise)).toBe(e.shortfallRupees);
      if (e.incentiveLineCount !== undefined) {
        expect(r.lines.filter((l) => l.code === 'incentive').length).toBe(e.incentiveLineCount);
      }
      for (const [code, rupees] of Object.entries<string>(e.lines ?? {})) {
        const line = r.lines.find((l) => l.code === code);
        expect(line, `line ${code}`).toBeDefined();
        expect(paiseToRupees(line!.amountPaise)).toBe(rupees);
      }
      expect(r.flags.map((f) => f.code).sort()).toEqual([...e.flags].sort());

      // invariants that must hold for every payroll
      const earn = r.lines.filter((l) => l.lineType === 'earning').reduce((s, l) => s + l.amountPaise, 0);
      const ded = r.lines.filter((l) => l.lineType === 'deduction').reduce((s, l) => s + l.amountPaise, 0);
      expect(earn).toBe(r.grossPaise);
      expect(ded).toBe(r.deductionsTotalPaise);
      expect(r.grossPaise).toBe(r.baseEarnedPaise + r.incentivesTotalPaise);
      expect(r.netPaise).toBe(Math.max(0, r.grossPaise - r.deductionsTotalPaise));
      expect(r.reviewStatus).toBe(e.flags.length > 0 ? 'flagged' : 'cleared');
    });
  }
});
