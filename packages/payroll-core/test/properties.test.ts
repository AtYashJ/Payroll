import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { calculatePayroll } from '../src/calculate.js';
import { monthDates, weekday } from '../src/dates.js';
import type { AttendanceDay, LeaveDay, PayrollInput } from '../src/types.js';
import { buildInput, fixtures } from './fixtureLoader.js';

const template = buildInput(fixtures.find((f) => f.id === 'T1')!);
const workingDates = monthDates('2026-11-01').filter((d) => weekday(d) !== 0);

/** random but valid month: each working day is present / half / short / absent / leave */
const dayKind = fc.constantFrom('present', 'half', 'short', 'absent', 'paidLeave', 'unpaidLeave');
const monthArb = fc.record({
  salary: fc.integer({ min: 100_000, max: 50_000_000 }),
  kinds: fc.array(dayKind, { minLength: workingDates.length, maxLength: workingDates.length }),
  late: fc.array(fc.integer({ min: 0, max: 90 }), { minLength: workingDates.length, maxLength: workingDates.length }),
  incentive: fc.integer({ min: 0, max: 500_000 }),
  deduction: fc.integer({ min: 0, max: 800_000 }),
});

function make(m: { salary: number; kinds: string[]; late: number[]; incentive: number; deduction: number }): PayrollInput {
  const attendance: AttendanceDay[] = [];
  const leaveDays: LeaveDay[] = [];
  workingDates.forEach((date, i) => {
    const k = m.kinds[i]!;
    if (k === 'present') attendance.push({ date, status: 'present', lateMinutes: m.late[i]! });
    else if (k === 'half') attendance.push({ date, status: 'half_day', lateMinutes: m.late[i]! });
    else if (k === 'short') attendance.push({ date, status: 'short', lateMinutes: 0 });
    else if (k === 'paidLeave') leaveDays.push({ date, fraction: 1, isPaid: true });
    else if (k === 'unpaidLeave') leaveDays.push({ date, fraction: 1, isPaid: false });
  });
  const entries: PayrollInput['entries'] = [];
  if (m.incentive > 0) entries.push({ id: 'i', kind: 'incentive', period: '2026-11-01', amountPaise: m.incentive, reason: 'b', status: 'active', idempotencyKey: 'i' });
  if (m.deduction > 0) entries.push({ id: 'd', kind: 'deduction', period: '2026-11-01', amountPaise: m.deduction, reason: 'd', status: 'active', idempotencyKey: 'd' });
  return { ...template, monthlySalaryPaise: m.salary, attendance, leaveDays, entries };
}

describe('properties (random months)', () => {
  it('net = max(0, gross - deductions) and the lines always add up to the totals', () => {
    fc.assert(fc.property(monthArb, (m) => {
      const r = calculatePayroll(make(m));
      const earn = r.lines.filter((l) => l.lineType === 'earning').reduce((s, l) => s + l.amountPaise, 0);
      const ded = r.lines.filter((l) => l.lineType === 'deduction').reduce((s, l) => s + l.amountPaise, 0);
      expect(earn).toBe(r.grossPaise);
      expect(ded).toBe(r.deductionsTotalPaise);
      expect(r.netPaise).toBe(Math.max(0, r.grossPaise - r.deductionsTotalPaise));
      expect(r.shortfallPaise).toBe(Math.max(0, r.deductionsTotalPaise - r.grossPaise));
      expect(Number.isInteger(r.netPaise)).toBe(true);
    }), { numRuns: 400 });
  });

  it('loss of pay never exceeds the salary for a full month', () => {
    fc.assert(fc.property(monthArb, (m) => {
      const r = calculatePayroll(make(m));
      const lop = r.lines.find((l) => l.code === 'loss_of_pay')?.amountPaise ?? 0;
      expect(lop).toBeLessThanOrEqual(m.salary);
    }), { numRuns: 400 });
  });

  it('making a day worse never raises net pay', () => {
    fc.assert(fc.property(monthArb, fc.integer({ min: 0, max: workingDates.length - 1 }), (m, idx) => {
      const worse = { ...m, kinds: m.kinds.map((k, i) => (i === idx ? 'absent' : k)) };
      expect(calculatePayroll(make(worse)).netPaise).toBeLessThanOrEqual(calculatePayroll(make(m)).netPaise);
    }), { numRuns: 400 });
  });

  it('is deterministic and does not change its input', () => {
    fc.assert(fc.property(monthArb, (m) => {
      const input = make(m);
      const copy = structuredClone(input);
      const a = calculatePayroll(input);
      const b = calculatePayroll(input);
      expect(a).toEqual(b);
      expect(input).toEqual(copy);
    }), { numRuns: 200 });
  });

  it('a joiner is never paid more than the full-month figure', () => {
    fc.assert(fc.property(monthArb, fc.integer({ min: 1, max: 30 }), (m, day) => {
      const full = calculatePayroll(make(m));
      const input = make(m);
      input.employee = { ...input.employee, joiningDate: `2026-11-${String(day).padStart(2, '0')}` };
      input.attendance = input.attendance.filter((a) => a.date >= input.employee.joiningDate);
      input.leaveDays = input.leaveDays.filter((l) => l.date >= input.employee.joiningDate);
      expect(calculatePayroll(input).baseEarnedPaise).toBeLessThanOrEqual(full.baseEarnedPaise);
    }), { numRuns: 300 });
  });
});
