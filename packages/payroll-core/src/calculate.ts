import { classifyMonth } from './classify.js';
import { computeFlags } from './flags.js';
import { assertInt, mulDivRound } from './money.js';
import { builtinMetricValues, evaluateRules } from './rules.js';
import type { PayEntry, PayrollInput, PayrollLine, PayrollResult } from './types.js';

export const ENGINE_VERSION = '0.1.0';

type LineDraft = Omit<PayrollLine, 'sortOrder'>;

/** one active entry per idempotency key, only for this period */
function usableEntries(entries: PayEntry[], period: string): PayEntry[] {
  const seen = new Set<string>();
  const out: PayEntry[] = [];
  for (const e of entries) {
    if (e.status !== 'active' || e.period !== period) continue;
    assertInt(e.amountPaise, `entry ${e.id} amount`);
    if (e.amountPaise <= 0) throw new Error(`entry ${e.id} amount must be positive`);
    if (seen.has(e.idempotencyKey)) continue; // duplicate submission: counted once
    seen.add(e.idempotencyKey);
    out.push(e);
  }
  return out;
}

/**
 * Pure function: one employee, one month in, payroll item and lines out.
 * Same input always gives the same output. No clock, no database, no network.
 */
export function calculatePayroll(input: PayrollInput): PayrollResult {
  assertInt(input.monthlySalaryPaise, 'monthlySalaryPaise');
  if (input.monthlySalaryPaise < 0) throw new Error('monthlySalaryPaise must not be negative');

  const cls = classifyMonth({
    period: input.period,
    joiningDate: input.employee.joiningDate,
    exitDate: input.employee.exitDate,
    weeklyOffDow: input.employee.weeklyOffDow,
    holidays: input.holidays,
    attendance: input.attendance,
    leaveDays: input.leaveDays,
  });

  const S = input.monthlySalaryPaise;
  const D = cls.daysInMonth;
  const unpaidDays = cls.unpaidHalves / 2;

  // base = round(S x (D - N) / D) ; loss of pay = round(S x U / D), U counted in halves
  const baseEarned = mulDivRound(S, D - cls.notEmployedDays, D);
  const lossOfPay = mulDivRound(S, cls.unpaidHalves, 2 * D);

  const entries = usableEntries(input.entries, input.period);
  const { applied, missing } = evaluateRules(input.rules, {
    period: input.period,
    employeeId: input.employee.id,
    designation: input.employee.designation,
    baseEarnedPaise: baseEarned,
    builtin: builtinMetricValues(cls),
    manual: input.metrics,
  });

  const earnings: LineDraft[] = [
    {
      lineType: 'earning',
      code: 'base_salary',
      description: 'Base salary',
      amountPaise: baseEarned,
      sourceType: 'system',
      sourceId: null,
      detail: { monthlySalaryPaise: S, daysInMonth: D, daysNotEmployed: cls.notEmployedDays },
    },
  ];
  const deductions: LineDraft[] = [];

  if (lossOfPay > 0) {
    deductions.push({
      lineType: 'deduction',
      code: 'loss_of_pay',
      description: `Loss of pay (${unpaidDays} day${unpaidDays === 1 ? '' : 's'})`,
      amountPaise: lossOfPay,
      sourceType: 'system',
      sourceId: null,
      detail: { unpaidDays, daysInMonth: D },
    });
  }

  const ruleLine = (ap: (typeof applied)[number], lineType: 'earning' | 'deduction'): LineDraft => ({
    lineType,
    code: ap.rule.lineCode ?? (lineType === 'earning' ? 'rule_incentive' : 'rule_deduction'),
    description: ap.rule.name,
    amountPaise: ap.amountPaise,
    sourceType: 'rule',
    sourceId: ap.rule.id,
    detail: ap.detail,
  });
  const entryLine = (e: PayEntry, lineType: 'earning' | 'deduction'): LineDraft => ({
    lineType,
    code: e.kind === 'incentive' ? 'incentive' : e.kind === 'deduction' ? 'fixed_deduction' : 'adjustment',
    description: e.reason,
    amountPaise: e.amountPaise,
    sourceType: e.kind.startsWith('adjustment') ? 'adjustment' : 'entry',
    sourceId: e.id,
    detail: { kind: e.kind, idempotencyKey: e.idempotencyKey },
  });

  for (const ap of applied) if (ap.rule.kind === 'incentive') earnings.push(ruleLine(ap, 'earning'));
  for (const e of entries) if (e.kind === 'incentive') earnings.push(entryLine(e, 'earning'));
  for (const e of entries) if (e.kind === 'adjustment_add') earnings.push(entryLine(e, 'earning'));

  for (const e of entries) if (e.kind === 'deduction') deductions.push(entryLine(e, 'deduction'));
  for (const ap of applied) if (ap.rule.kind === 'deduction') deductions.push(ruleLine(ap, 'deduction'));
  for (const e of entries) if (e.kind === 'adjustment_deduct') deductions.push(entryLine(e, 'deduction'));

  const lines: PayrollLine[] = [...earnings, ...deductions].map((l, i) => ({ ...l, sortOrder: i + 1 }));

  const sum = (t: 'earning' | 'deduction', skipBase: boolean) =>
    lines
      .filter((l) => l.lineType === t && !(skipBase && l.code === 'base_salary'))
      .reduce((acc, l) => acc + l.amountPaise, 0);

  const incentivesTotal = sum('earning', true);
  const gross = baseEarned + incentivesTotal;
  const deductionsTotal = sum('deduction', false);
  const net = Math.max(0, gross - deductionsTotal);
  const shortfall = Math.max(0, deductionsTotal - gross);

  const flags = computeFlags({
    input,
    cls,
    grossPaise: gross,
    deductionsTotalPaise: deductionsTotal,
    netPaise: net,
    shortfallPaise: shortfall,
    applied,
    missing,
    entriesUsed: entries,
  });

  return {
    monthlySalaryPaise: S,
    daysInMonth: D,
    daysNotEmployed: cls.notEmployedDays,
    unpaidDays,
    paidLeaveDays: cls.paidLeaveHalves / 2,
    lateMarks: cls.lateMarks,
    lateMinutes: cls.lateMinutes,
    baseEarnedPaise: baseEarned,
    incentivesTotalPaise: incentivesTotal,
    grossPaise: gross,
    deductionsTotalPaise: deductionsTotal,
    netPaise: net,
    shortfallPaise: shortfall,
    reviewStatus: flags.some((f) => !f.blocking) ? 'flagged' : 'cleared',
    flags,
    lines,
    calcSnapshot: {
      engineVersion: ENGINE_VERSION,
      period: input.period,
      employeeId: input.employee.id,
      monthlySalaryPaise: S,
      settings: input.settings,
      days: {
        inMonth: D,
        notEmployed: cls.notEmployedDays,
        unpaid: unpaidDays,
        workingDays: cls.workingDays,
        absentDates: cls.absentDates,
      },
      rulesApplied: applied.map((a) => ({ ruleId: a.rule.id, effectiveFrom: a.rule.effectiveFrom })),
      entryIds: entries.map((e) => e.id),
    },
  };
}
