import { roundDiv, toHundredths } from './money.js';
import type { Paise } from './money.js';
import type { Classification } from './classify.js';
import { BUILTIN_METRICS } from './types.js';
import type { PayRule, RuleOperator } from './types.js';

/** All metric values are integer hundredths (so 2.5 days = 250, 12.34 percent = 1234). */
export type MetricValues = Record<string, number>;

export function builtinMetricValues(c: Classification): MetricValues {
  return {
    absent_days: c.absentHalves * 50,
    unpaid_leave_days: c.unpaidLeaveHalves * 50,
    late_marks: c.lateMarks * 100,
    late_minutes: c.lateMinutes * 100,
    half_days: c.halfDayCount * 100,
    present_days: c.presentHalves * 50,
    attendance_percent:
      c.workingDays > 0 ? Number(roundDiv(BigInt(c.presentHalves) * 10000n, BigInt(2 * c.workingDays))) : 0,
  };
}

export function compare(m: number, op: RuleOperator, t: number): boolean {
  switch (op) {
    case '=':
      return m === t;
    case '<>':
      return m !== t;
    case '<':
      return m < t;
    case '<=':
      return m <= t;
    case '>':
      return m > t;
    case '>=':
      return m >= t;
  }
}

export interface RuleContext {
  period: string;
  employeeId: string;
  designation: string;
  baseEarnedPaise: Paise;
  builtin: MetricValues;
  /** store-defined manual metrics for this employee-month, in their own units (decimal) */
  manual: Record<string, number>;
}

export interface AppliedRule {
  rule: PayRule;
  amountPaise: Paise;
  detail: Record<string, unknown>;
}

export interface MissingMetric {
  ruleId: string;
  metric: string;
}

function isEffective(rule: PayRule, period: string): boolean {
  return rule.active && rule.effectiveFrom <= period && (rule.effectiveTo === null || period < rule.effectiveTo);
}

function inScope(rule: PayRule, ctx: RuleContext): boolean {
  switch (rule.scope.type) {
    case 'all':
      return true;
    case 'designation':
      return rule.scope.designation === ctx.designation;
    case 'employee':
      return rule.scope.employeeId === ctx.employeeId;
  }
}

/** percent with up to 4 decimals -> integer in millionths of a whole (10 percent = 100000) */
function percentMillionths(percent: number): bigint {
  return BigInt(Math.round(percent * 10000));
}

/**
 * Deterministic: rules are taken in (priority, id) order, every matching rule applies
 * additively, each rule at most once, and a rule that works out to zero produces nothing.
 */
export function evaluateRules(rules: PayRule[], ctx: RuleContext): { applied: AppliedRule[]; missing: MissingMetric[] } {
  const ordered = [...rules].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const applied: AppliedRule[] = [];
  const missing: MissingMetric[] = [];

  for (const rule of ordered) {
    if (!isEffective(rule, ctx.period) || !inScope(rule, ctx)) continue;

    let m: number;
    if ((BUILTIN_METRICS as readonly string[]).includes(rule.metric)) {
      m = ctx.builtin[rule.metric] ?? 0;
    } else if (Object.prototype.hasOwnProperty.call(ctx.manual, rule.metric)) {
      m = toHundredths(ctx.manual[rule.metric] as number);
    } else {
      missing.push({ ruleId: rule.id, metric: rule.metric });
      continue;
    }
    const t = toHundredths(rule.threshold);
    if (!compare(m, rule.operator, t)) continue;

    let amount: bigint;
    const detail: Record<string, unknown> = {
      ruleId: rule.id,
      ruleName: rule.name,
      effectiveFrom: rule.effectiveFrom,
      metric: rule.metric,
      metricValue: m / 100,
      calcType: rule.calcType,
    };
    switch (rule.calcType) {
      case 'fixed':
        amount = BigInt(requirePaise(rule));
        break;
      case 'per_unit_above': {
        const units = Math.max(0, m - t); // hundredths of a unit
        amount = roundDiv(BigInt(requirePaise(rule)) * BigInt(units), 100n);
        detail.units = units / 100;
        detail.ratePaise = rule.amountPaise;
        break;
      }
      case 'percent_of_base':
        amount = roundDiv(BigInt(ctx.baseEarnedPaise) * percentMillionths(requirePercent(rule)), 1_000_000n);
        detail.percent = rule.percent;
        break;
      case 'percent_of_metric':
        // the manual metric is in rupees, so its hundredths are paise
        amount = roundDiv(BigInt(Math.max(0, m)) * percentMillionths(requirePercent(rule)), 1_000_000n);
        detail.percent = rule.percent;
        break;
    }
    if (rule.capPaise !== null && amount > BigInt(rule.capPaise)) {
      amount = BigInt(rule.capPaise);
      detail.capped = true;
    }
    if (amount <= 0n) continue;
    applied.push({ rule, amountPaise: Number(amount), detail });
  }
  return { applied, missing };
}

function requirePaise(rule: PayRule): number {
  if (rule.amountPaise === null || !Number.isInteger(rule.amountPaise)) {
    throw new Error(`rule ${rule.id} (${rule.calcType}) needs amountPaise`);
  }
  return rule.amountPaise;
}
function requirePercent(rule: PayRule): number {
  if (rule.percent === null) throw new Error(`rule ${rule.id} (${rule.calcType}) needs percent`);
  return rule.percent;
}
