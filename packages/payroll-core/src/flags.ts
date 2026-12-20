import type { Classification } from './classify.js';
import { toHundredths } from './money.js';
import type { AppliedRule, MissingMetric } from './rules.js';
import type { Flag, PayEntry, PayrollInput } from './types.js';

export interface FlagArgs {
  input: PayrollInput;
  cls: Classification;
  grossPaise: number;
  deductionsTotalPaise: number;
  netPaise: number;
  shortfallPaise: number;
  applied: AppliedRule[];
  missing: MissingMetric[];
  entriesUsed: PayEntry[];
}

/**
 * Review flags (put the employee in the store manager's exception queue) and
 * blocking flags (must be resolved before finalization). Thresholds come from the
 * store's own settings; there are no built-in numbers.
 */
export function computeFlags(a: FlagArgs): Flag[] {
  const flags: Flag[] = [];
  const { input, cls } = a;
  const s = input.settings;

  if (cls.incompleteDates.length > 0) {
    flags.push({
      code: 'incomplete_attendance',
      blocking: true,
      message: 'Attendance record without a check-out',
      detail: { dates: cls.incompleteDates },
    });
  }

  if (cls.absentHalves > 0) {
    flags.push({
      code: 'absent_without_leave',
      blocking: false,
      message: 'Absent without leave',
      detail: { days: cls.absentHalves / 2, dates: cls.absentDates },
    });
  }

  if (cls.workingDays > 0 && cls.attendanceRecords === 0 && cls.leaveRecords === 0) {
    flags.push({ code: 'no_attendance', blocking: false, message: 'No attendance or leave all month' });
  }

  if (a.shortfallPaise > 0) {
    flags.push({
      code: 'net_floored',
      blocking: false,
      message: 'Deductions exceed gross; net pay floored at zero',
      detail: { shortfallPaise: a.shortfallPaise },
    });
  }

  const prev = input.history.previousNetPaise;
  if (prev !== null) {
    const diff = Math.abs(a.netPaise - prev);
    const t100 = toHundredths(s.reviewChangePercent);
    const changed = prev === 0 ? a.netPaise > 0 : BigInt(diff) * 10000n > BigInt(t100) * BigInt(prev);
    if (changed) {
      flags.push({
        code: 'change_vs_last_month',
        blocking: false,
        message: `Net pay differs from last month by more than ${s.reviewChangePercent}%`,
        detail: { previousNetPaise: prev, netPaise: a.netPaise },
      });
    }
  }

  if (input.salaryChangedThisMonth) {
    flags.push({ code: 'salary_changed', blocking: false, message: 'Salary changed this month' });
  }

  if (cls.notEmployedDays > 0) {
    flags.push({
      code: 'joiner_or_leaver',
      blocking: false,
      message: 'Joined or left during the month',
      detail: { daysNotEmployed: cls.notEmployedDays },
    });
  }

  if (s.deductionCapPercent !== null) {
    const cap100 = toHundredths(s.deductionCapPercent);
    if (BigInt(a.deductionsTotalPaise) * 10000n > BigInt(cap100) * BigInt(a.grossPaise)) {
      flags.push({
        code: 'deduction_cap_breach',
        blocking: false,
        message: `Deductions exceed ${s.deductionCapPercent}% of gross`,
        detail: { grossPaise: a.grossPaise, deductionsTotalPaise: a.deductionsTotalPaise },
      });
    }
  }

  const before = input.history.ruleIdsFiredBefore;
  if (before !== null) {
    for (const ap of a.applied) {
      if (!before.includes(ap.rule.id)) {
        flags.push({
          code: 'rule_first_time',
          blocking: false,
          message: `Rule "${ap.rule.name}" applied for the first time`,
          detail: { ruleId: ap.rule.id },
        });
      }
    }
  }

  if (s.manualEntryReviewAmountPaise !== null) {
    for (const e of a.entriesUsed) {
      if (e.amountPaise > s.manualEntryReviewAmountPaise) {
        flags.push({
          code: 'manual_entry_above_limit',
          blocking: false,
          message: 'Manual entry above the store limit',
          detail: { entryId: e.id, amountPaise: e.amountPaise },
        });
      }
    }
  }

  for (const m of a.missing) {
    flags.push({
      code: 'missing_metric',
      blocking: false,
      message: `Metric "${m.metric}" has no value this month`,
      detail: { ruleId: m.ruleId, metric: m.metric },
    });
  }
  return flags;
}
