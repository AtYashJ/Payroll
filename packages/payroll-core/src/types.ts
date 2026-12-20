import type { Paise } from './money.js';

export type AttendanceStatus = 'present' | 'half_day' | 'short' | 'incomplete';
export interface AttendanceDay {
  date: string;
  status: AttendanceStatus;
  /** minutes after shift start + grace; 0 when on time */
  lateMinutes: number;
}

/** one working day covered by an approved leave request */
export interface LeaveDay {
  date: string;
  fraction: 0.5 | 1;
  isPaid: boolean;
}

export type RuleKind = 'incentive' | 'deduction';
export type RuleOperator = '=' | '<>' | '<' | '<=' | '>' | '>=';
export type RuleCalc = 'fixed' | 'per_unit_above' | 'percent_of_base' | 'percent_of_metric';
export type RuleScope =
  | { type: 'all' }
  | { type: 'designation'; designation: string }
  | { type: 'employee'; employeeId: string };

export interface PayRule {
  id: string;
  kind: RuleKind;
  name: string;
  scope: RuleScope;
  /** built-in metric (see BUILTIN_METRICS) or a store-defined manual metric key */
  metric: string;
  operator: RuleOperator;
  /** in the metric's own units, at most 2 decimals */
  threshold: number;
  calcType: RuleCalc;
  /** for fixed and per_unit_above */
  amountPaise: Paise | null;
  /** for percent_of_*: 10 means 10 percent, at most 4 decimals */
  percent: number | null;
  capPaise: Paise | null;
  priority: number;
  /** first of a month, inclusive */
  effectiveFrom: string;
  /** first of a month, exclusive; null = open ended */
  effectiveTo: string | null;
  active: boolean;
  /** payslip line code, e.g. 'late_coming'; defaults to rule_incentive / rule_deduction */
  lineCode?: string;
}

export type EntryKind = 'incentive' | 'deduction' | 'adjustment_add' | 'adjustment_deduct';
export interface PayEntry {
  id: string;
  kind: EntryKind;
  period: string;
  amountPaise: Paise;
  reason: string;
  /** only 'active' entries count; voided entries are ignored */
  status: 'active' | 'inactive';
  idempotencyKey: string;
}

/** store-policy values the engine needs. No defaults: the caller must supply them. */
export interface PayrollSettings {
  /** flag when net pay differs from last month by more than this percent */
  reviewChangePercent: number;
  /** flag a manual entry above this amount; null = not used */
  manualEntryReviewAmountPaise: Paise | null;
  /** flag when total deductions exceed this percent of gross; null = not used */
  deductionCapPercent: number | null;
}

export interface PayrollInput {
  /** first day of the month being paid */
  period: string;
  employee: {
    id: string;
    designation: string;
    joiningDate: string;
    exitDate: string | null;
    /** 0 = Sunday ... 6 = Saturday */
    weeklyOffDow: number;
  };
  monthlySalaryPaise: Paise;
  salaryChangedThisMonth: boolean;
  attendance: AttendanceDay[];
  leaveDays: LeaveDay[];
  holidays: string[];
  rules: PayRule[];
  entries: PayEntry[];
  /** store-defined manual metrics for this employee and month, e.g. sales_amount in rupees */
  metrics: Record<string, number>;
  settings: PayrollSettings;
  history: {
    /** last month's net pay; null if there is none */
    previousNetPaise: Paise | null;
    /** ids of rules that fired in earlier months; null = no history yet */
    ruleIdsFiredBefore: string[] | null;
  };
}

export type LineType = 'earning' | 'deduction';
export type LineSource = 'system' | 'rule' | 'entry' | 'leave' | 'adjustment';
export interface PayrollLine {
  lineType: LineType;
  code: string;
  description: string;
  amountPaise: Paise;
  sourceType: LineSource;
  sourceId: string | null;
  detail: Record<string, unknown>;
  sortOrder: number;
}

export type FlagCode =
  | 'absent_without_leave'
  | 'no_attendance'
  | 'net_floored'
  | 'change_vs_last_month'
  | 'salary_changed'
  | 'joiner_or_leaver'
  | 'deduction_cap_breach'
  | 'rule_first_time'
  | 'manual_entry_above_limit'
  | 'missing_metric'
  | 'incomplete_attendance';

export interface Flag {
  code: FlagCode;
  /** blocking flags must be resolved before the run can finalize */
  blocking: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

/** matches the columns of the payroll_item table */
export interface PayrollResult {
  monthlySalaryPaise: Paise;
  daysInMonth: number;
  daysNotEmployed: number;
  /** unpaid days, may end in .5 */
  unpaidDays: number;
  paidLeaveDays: number;
  lateMarks: number;
  lateMinutes: number;
  baseEarnedPaise: Paise;
  /** all earnings other than base salary (incentives and positive adjustments) */
  incentivesTotalPaise: Paise;
  grossPaise: Paise;
  deductionsTotalPaise: Paise;
  netPaise: Paise;
  /** amount by which deductions exceeded gross (net is floored at zero) */
  shortfallPaise: Paise;
  reviewStatus: 'cleared' | 'flagged';
  flags: Flag[];
  lines: PayrollLine[];
  calcSnapshot: Record<string, unknown>;
}

export const BUILTIN_METRICS = [
  'absent_days',
  'unpaid_leave_days',
  'late_marks',
  'late_minutes',
  'half_days',
  'present_days',
  'attendance_percent',
] as const;
export type BuiltinMetric = (typeof BUILTIN_METRICS)[number];
