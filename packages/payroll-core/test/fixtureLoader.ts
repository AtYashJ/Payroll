import golden from '../fixtures/golden.json';
import { monthDates, weekday } from '../src/dates.js';
import { rupeesToPaise } from '../src/money.js';
import type { AttendanceDay, PayEntry, PayRule, PayrollInput } from '../src/types.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Fixture {
  id: string;
  title: string;
  layer?: string;
  note?: string;
  expected?: any;
  [k: string]: any;
}

export const fixtures: Fixture[] = (golden as any).fixtures;
const defaults = (golden as any).defaults;

const opt = (s: string | null | undefined) => (s === null || s === undefined ? null : rupeesToPaise(s));

function expandAttendance(f: any, employee: any, holidays: string[], leaveDates: Set<string>): AttendanceDay[] {
  const spec = f.attendance;
  if (spec.mode === 'none') return [];
  const out: AttendanceDay[] = [];
  const hol = new Set(holidays);
  for (const date of monthDates(f.period)) {
    if (date < employee.joiningDate || (employee.exitDate && date > employee.exitDate)) continue;
    if (weekday(date) === employee.weeklyOffDow || hol.has(date)) continue;
    if (leaveDates.has(date) || spec.absent.includes(date)) continue;
    const status = spec.half.includes(date) ? 'half_day' : spec.short.includes(date) ? 'short' : 'present';
    out.push({ date, status, lateMinutes: spec.late[date] ?? 0 });
  }
  return out;
}

/** merge a fixture over the defaults and expand the compact spec into a full PayrollInput */
export function buildInput(fixture: Fixture): PayrollInput {
  const f: any = structuredClone({ ...defaults, ...fixture }); // clone so tests can never mutate shared defaults
  const leaveDays = f.leave.map((l: any) => ({ date: l.date, fraction: l.fraction, isPaid: l.isPaid }));
  const rules: PayRule[] = f.rules.map((r: any) => ({
    id: r.id, kind: r.kind, name: r.name, scope: r.scope, metric: r.metric, operator: r.operator,
    threshold: r.threshold, calcType: r.calcType, amountPaise: opt(r.amountRupees), percent: r.percent ?? null,
    capPaise: opt(r.capRupees), priority: r.priority, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo,
    active: r.active, lineCode: r.lineCode,
  }));
  const entries: PayEntry[] = f.entries.map((e: any) => ({
    id: e.id, kind: e.kind, period: e.period, amountPaise: rupeesToPaise(e.amountRupees),
    reason: e.reason, status: e.status, idempotencyKey: e.idempotencyKey,
  }));
  return {
    period: f.period,
    employee: f.employee,
    monthlySalaryPaise: rupeesToPaise(f.salaryRupees),
    salaryChangedThisMonth: f.salaryChangedThisMonth,
    attendance: expandAttendance(f, f.employee, f.holidays, new Set(leaveDays.map((l: any) => l.date))),
    leaveDays,
    holidays: f.holidays,
    rules,
    entries,
    metrics: f.metrics,
    settings: {
      reviewChangePercent: f.settings.reviewChangePercent,
      manualEntryReviewAmountPaise: opt(f.settings.manualEntryReviewAmountRupees),
      deductionCapPercent: f.settings.deductionCapPercent,
    },
    history: { previousNetPaise: opt(f.history.previousNetRupees), ruleIdsFiredBefore: f.history.ruleIdsFiredBefore },
  };
}
