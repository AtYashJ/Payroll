import { describe, expect, it } from 'vitest';
import { calculatePayroll } from '../src/calculate.js';
import { classifyMonth } from '../src/classify.js';
import { paiseToRupees, rupeesToPaise, mulDivRound } from '../src/money.js';
import type { PayRule, PayrollInput } from '../src/types.js';
import { buildInput, fixtures } from './fixtureLoader.js';

const base = (): PayrollInput => buildInput(fixtures.find((f) => f.id === 'T1')!);
const rule = (over: Partial<PayRule>): PayRule => ({
  id: 'r1', kind: 'incentive', name: 'rule', scope: { type: 'all' }, metric: 'absent_days', operator: '=', threshold: 0,
  calcType: 'fixed', amountPaise: 50000, percent: null, capPaise: null, priority: 1,
  effectiveFrom: '2026-01-01', effectiveTo: null, active: true, ...over,
});

describe('money', () => {
  it('parses and prints rupees exactly', () => {
    expect(rupeesToPaise('20,000')).toBe(2_000_000);
    expect(rupeesToPaise('₹1,333.3')).toBe(133_330);
    expect(paiseToRupees(133_333)).toBe('1333.33');
    expect(() => rupeesToPaise('12.345')).toThrow();
  });
  it('rounds half up once, never from a rounded daily rate', () => {
    expect(mulDivRound(2_000_000, 2, 30)).toBe(133_333); // 1,333.33 not 1,333.34
    expect(mulDivRound(1, 1, 2)).toBe(1); // 0.5 rounds up
    expect(mulDivRound(1, 1, 3)).toBe(0);
  });
});

describe('classification', () => {
  const common = { period: '2026-11-01', joiningDate: '2026-01-01', exitDate: null, weeklyOffDow: 0, holidays: [] as string[] };
  it('a half-day paid leave plus present attendance leaves nothing unpaid', () => {
    const input = base();
    input.leaveDays = [{ date: '2026-11-10', fraction: 0.5, isPaid: true }];
    const r = calculatePayroll(input);
    expect(r.unpaidDays).toBe(0);
    expect(r.paidLeaveDays).toBe(0.5);
    expect(paiseToRupees(r.netPaise)).toBe('20000.00');
  });
  it('a half-day paid leave plus half-day attendance leaves nothing unpaid', () => {
    const input = base();
    input.attendance = input.attendance.map((a) => (a.date === '2026-11-10' ? { ...a, status: 'half_day' as const } : a));
    input.leaveDays = [{ date: '2026-11-10', fraction: 0.5, isPaid: true }];
    expect(calculatePayroll(input).unpaidDays).toBe(0);
  });
  it('a half-day unpaid leave with no attendance makes the whole day unpaid', () => {
    const input = base();
    input.attendance = input.attendance.filter((a) => a.date !== '2026-11-10');
    input.leaveDays = [{ date: '2026-11-10', fraction: 0.5, isPaid: false }];
    const r = calculatePayroll(input);
    expect(r.unpaidDays).toBe(1);
    expect(paiseToRupees(r.netPaise)).toBe('19333.33');
  });
  it('a half-day paid leave with no attendance leaves the other half unpaid', () => {
    const input = base();
    input.attendance = input.attendance.filter((a) => a.date !== '2026-11-10');
    input.leaveDays = [{ date: '2026-11-10', fraction: 0.5, isPaid: true }];
    expect(calculatePayroll(input).unpaidDays).toBe(0.5);
  });
  it('attendance on a weekly off or holiday never creates unpaid time', () => {
    const c = classifyMonth({ ...common, holidays: ['2026-11-12'], attendance: [
      { date: '2026-11-08', status: 'half_day', lateMinutes: 30 }, // Sunday
      { date: '2026-11-12', status: 'short', lateMinutes: 30 },    // holiday
    ], leaveDays: [] });
    expect(c.lateMarks).toBe(0);
    expect(c.halfDayCount).toBe(0);
    expect(c.absentDates).not.toContain('2026-11-08');
  });
  it('incomplete attendance is provisional and blocking', () => {
    const input = base();
    input.attendance[0] = { ...input.attendance[0]!, status: 'incomplete' };
    const r = calculatePayroll(input);
    expect(r.netPaise).toBe(2_000_000);
    expect(r.flags.find((f) => f.code === 'incomplete_attendance')?.blocking).toBe(true);
    expect(r.reviewStatus).toBe('cleared'); // blocking flags do not count as review flags
  });
  it('rejects duplicate or out-of-month records', () => {
    const input = base();
    input.attendance.push(input.attendance[0]!);
    expect(() => calculatePayroll(input)).toThrow(/duplicate/);
    const input2 = base();
    input2.leaveDays = [{ date: '2026-12-01', fraction: 1, isPaid: true }];
    expect(() => calculatePayroll(input2)).toThrow(/outside the month/);
  });
  it('handles an exit date', () => {
    const input = base();
    input.employee.exitDate = '2026-11-15';
    input.attendance = input.attendance.filter((a) => a.date <= '2026-11-15');
    const r = calculatePayroll(input);
    expect(r.daysNotEmployed).toBe(15);
    expect(paiseToRupees(r.netPaise)).toBe('10000.00');
    expect(r.flags.map((f) => f.code)).toEqual(['joiner_or_leaver']);
  });
});

describe('rule engine', () => {
  it('percent of base uses the prorated base salary', () => {
    const input = base();
    input.rules = [rule({ calcType: 'percent_of_base', amountPaise: null, percent: 10 })];
    expect(paiseToRupees(calculatePayroll(input).netPaise)).toBe('22000.00');
  });
  it('percent of a manual metric (sales in rupees), with a cap', () => {
    const input = base();
    input.metrics = { sales_amount: 250000 };
    input.rules = [rule({ metric: 'sales_amount', operator: '>=', threshold: 100000, calcType: 'percent_of_metric', amountPaise: null, percent: 1, capPaise: 300000 })];
    const r = calculatePayroll(input); // 1% of 250,000 = 2,500, below the 3,000 cap
    expect(paiseToRupees(r.incentivesTotalPaise)).toBe('2500.00');
    input.metrics = { sales_amount: 900000 }; // 9,000 capped to 3,000
    expect(paiseToRupees(calculatePayroll(input).incentivesTotalPaise)).toBe('3000.00');
  });
  it('a missing manual metric is flagged and the rule is skipped', () => {
    const input = base();
    input.rules = [rule({ metric: 'sales_amount', operator: '>=', threshold: 1 })];
    const r = calculatePayroll(input);
    expect(r.incentivesTotalPaise).toBe(0);
    expect(r.flags.map((f) => f.code)).toEqual(['missing_metric']);
  });
  it('respects scope and effective months', () => {
    const input = base();
    input.rules = [
      rule({ id: 'a', scope: { type: 'designation', designation: 'Manager' } }),
      rule({ id: 'b', scope: { type: 'employee', employeeId: 'someone-else' } }),
      rule({ id: 'c', effectiveFrom: '2026-12-01' }),
      rule({ id: 'd', effectiveTo: '2026-11-01' }),
      rule({ id: 'e', active: false }),
    ];
    expect(calculatePayroll(input).incentivesTotalPaise).toBe(0);
    input.rules = [rule({ id: 'ok', scope: { type: 'designation', designation: 'Cashier' } })];
    expect(calculatePayroll(input).incentivesTotalPaise).toBe(50000);
  });
  it('every matching rule applies once, in a stable order', () => {
    const input = base();
    input.rules = [rule({ id: 'z', priority: 1 }), rule({ id: 'a', priority: 1, amountPaise: 10000 })];
    const r = calculatePayroll(input);
    expect(r.lines.filter((l) => l.sourceType === 'rule').map((l) => l.sourceId)).toEqual(['a', 'z']);
  });
  it('a store-defined late-coming charge per minute works through late_minutes', () => {
    const input = base();
    input.attendance[0] = { ...input.attendance[0]!, lateMinutes: 30 };
    input.attendance[1] = { ...input.attendance[1]!, lateMinutes: 15 };
    input.rules = [rule({ kind: 'deduction', metric: 'late_minutes', operator: '>', threshold: 0, calcType: 'per_unit_above', amountPaise: 200, lineCode: 'late_coming' })];
    const r = calculatePayroll(input);
    expect(paiseToRupees(r.lines.find((l) => l.code === 'late_coming')!.amountPaise)).toBe('90.00'); // 45 min x 2.00
  });
});

describe('review flags use only the store\'s own thresholds', () => {
  it('flags a change versus last month beyond the store percentage, and not within it', () => {
    const input = base();
    input.history.previousNetPaise = 1_600_000; // 16,000 -> 20,000 is +25%
    expect(calculatePayroll(input).flags.map((f) => f.code)).toContain('change_vs_last_month');
    input.settings.reviewChangePercent = 30;
    expect(calculatePayroll(input).flags.map((f) => f.code)).not.toContain('change_vs_last_month');
  });
  it('flags a deduction-cap breach', () => {
    const input = base();
    input.entries = [{ id: 'e', kind: 'deduction', period: '2026-11-01', amountPaise: 1_200_000, reason: 'x', status: 'active', idempotencyKey: 'k' }];
    input.settings.deductionCapPercent = 50;
    expect(calculatePayroll(input).flags.map((f) => f.code)).toContain('deduction_cap_breach');
    input.settings.deductionCapPercent = 70;
    expect(calculatePayroll(input).flags.map((f) => f.code)).not.toContain('deduction_cap_breach');
  });
  it('flags a rule firing for the first time and a large manual entry', () => {
    const input = base();
    input.rules = [rule({})];
    input.entries = [{ id: 'e', kind: 'incentive', period: '2026-11-01', amountPaise: 500_000, reason: 'x', status: 'active', idempotencyKey: 'k' }];
    input.history.ruleIdsFiredBefore = [];
    input.settings.manualEntryReviewAmountPaise = 100_000;
    const codes = calculatePayroll(input).flags.map((f) => f.code);
    expect(codes).toContain('rule_first_time');
    expect(codes).toContain('manual_entry_above_limit');
  });
  it('flags a salary change this month', () => {
    const input = base();
    input.salaryChangedThisMonth = true;
    expect(calculatePayroll(input).flags.map((f) => f.code)).toEqual(['salary_changed']);
  });
});

describe('adjustments and determinism', () => {
  it('adjustments appear as their own lines and count in the totals', () => {
    const input = base();
    input.entries = [
      { id: 'a1', kind: 'adjustment_add', period: '2026-11-01', amountPaise: 66667, reason: 'Wrongly marked unpaid day', status: 'active', idempotencyKey: 'adj-1' },
      { id: 'a2', kind: 'adjustment_deduct', period: '2026-11-01', amountPaise: 10000, reason: 'Overpaid last month', status: 'active', idempotencyKey: 'adj-2' },
    ];
    const r = calculatePayroll(input);
    expect(paiseToRupees(r.netPaise)).toBe('20566.67');
    expect(r.lines.filter((l) => l.sourceType === 'adjustment')).toHaveLength(2);
  });
  it('ignores entries for other months', () => {
    const input = base();
    input.entries = [{ id: 'e', kind: 'incentive', period: '2026-10-01', amountPaise: 100000, reason: 'x', status: 'active', idempotencyKey: 'k' }];
    expect(calculatePayroll(input).netPaise).toBe(2_000_000);
  });
  it('recalculating the same input gives an identical result', () => {
    const input = buildInput(fixtures.find((f) => f.id === 'T10')!);
    expect(calculatePayroll(input)).toEqual(calculatePayroll(structuredClone(input)));
  });
  it('rejects non-integer money', () => {
    const input = base();
    input.monthlySalaryPaise = 100.5;
    expect(() => calculatePayroll(input)).toThrow(/integer/);
  });
});
