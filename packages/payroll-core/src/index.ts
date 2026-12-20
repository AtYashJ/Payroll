export type AttendanceStatus = "present" | "half_day" | "short";

export interface PayrollDay {
  date: string;
  weeklyOff: boolean;
  holiday: boolean;
  attendance?: {
    status: AttendanceStatus;
    lateMark: boolean;
  };
  approvedLeave?: {
    status: "approved" | "pending" | "rejected";
    payType: "paid" | "unpaid";
    fraction: number;
  };
}

export interface ManualPayrollEntry {
  id: string;
  kind: "incentive" | "deduction";
  amountPaise: number;
  status: "approved" | "pending" | "rejected";
  reason: string;
  idempotencyKey: string;
}

export interface PayrollRule {
  id: string;
  kind: "incentive" | "deduction";
  metric: "absent_days" | "late_marks";
  condition: {
    operator: "=" | ">" | ">=" | "<" | "<=";
    threshold: number;
  };
  calculation: {
    type: "FIXED" | "PER_UNIT_ABOVE";
    amountPaise: number;
  };
  scope: string;
  effectiveFrom: string;
  effectiveTo: string;
}

export interface PayrollInput {
  period: { year: number; month: number };
  monthlySalaryPaise: number;
  joiningDate: string;
  exitDate: string | null;
  weeklyOffWeekday: number;
  days: PayrollDay[];
  manualEntries?: ManualPayrollEntry[];
  rules?: PayrollRule[];
}

export interface PayrollLine {
  kind: "earning" | "deduction";
  code: string;
  label: string;
  amountPaise: number;
}

export interface PayrollException {
  code: "ABSENCE_WITHOUT_LEAVE" | "NO_ATTENDANCE_ALL_MONTH" | "NET_PAY_ZERO";
  message: string;
}

export interface PayrollResult {
  baseSalaryEarnedPaise: number;
  lopPaise: number;
  approvedIncentivesPaise: number;
  fixedDeductionsPaise: number;
  ruleIncentivesPaise: number;
  ruleDeductionsPaise: number;
  grossEarningsPaise: number;
  totalDeductionsPaise: number;
  netPayPaise: number;
  shortfallPaise: number;
  unpaidDays: number;
  notEmployedDays: number;
  lateMarks: number;
  absentDays: number;
  lines: PayrollLine[];
  exceptions: PayrollException[];
}

/** Integer-only half-up rounding for non-negative monetary amounts. */
export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n) throw new RangeError("numerator must not be negative");
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return quotient + (remainder * 2n >= denominator ? 1n : 0n);
}

function roundedRatio(amount: number, numerator: number, denominator: number): number {
  const result = roundHalfUp(BigInt(amount) * BigInt(numerator), BigInt(denominator));
  const value = Number(result);
  if (!Number.isSafeInteger(value)) throw new RangeError("calculated amount exceeds safe integer range");
  return value;
}

function assertMoney(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative safe integer in paise`);
  }
}

function attendanceUnpaidFraction(status: AttendanceStatus | undefined): number {
  if (status === "half_day") return 0.5;
  if (status === "short") return 1;
  return 0;
}

function matches(value: number, operator: PayrollRule["condition"]["operator"], threshold: number): boolean {
  switch (operator) {
    case "=": return value === threshold;
    case ">": return value > threshold;
    case ">=": return value >= threshold;
    case "<": return value < threshold;
    case "<=": return value <= threshold;
  }
}

function isInEmployment(date: string, joiningDate: string, exitDate: string | null): boolean {
  return date >= joiningDate && (exitDate === null || date <= exitDate);
}

function periodKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function calculatePayroll(input: PayrollInput): PayrollResult {
  assertMoney(input.monthlySalaryPaise, "monthlySalaryPaise");
  if (!Number.isInteger(input.period.year) || input.period.year < 1 ||
      !Number.isInteger(input.period.month) || input.period.month < 1 || input.period.month > 12) {
    throw new TypeError("period must contain a valid year and month");
  }
  if (!Number.isInteger(input.weeklyOffWeekday) || input.weeklyOffWeekday < 0 || input.weeklyOffWeekday > 6) {
    throw new TypeError("weeklyOffWeekday must be between 0 and 6");
  }

  const year = input.period.year;
  const month = input.period.month;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (input.days.length !== daysInMonth) {
    throw new TypeError(`days must contain exactly ${daysInMonth} calendar records`);
  }

  const manualEntries = input.manualEntries ?? [];
  const rules = input.rules ?? [];
  for (const entry of manualEntries) assertMoney(entry.amountPaise, `manualEntries[${entry.id}].amountPaise`);
  for (const rule of rules) assertMoney(rule.calculation.amountPaise, `rules[${rule.id}].amountPaise`);

  let notEmployedDays = 0;
  let unpaidHalfDays = 0;
  let lateMarks = 0;
  let absentDays = 0;
  let attendanceOrLeaveRecords = 0;
  let employedWorkingDays = 0;
  let absenceWithoutLeave = false;

  for (let index = 0; index < input.days.length; index += 1) {
    const day = input.days[index];
    const expectedDate = `${year}-${String(month).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
    if (day.date !== expectedDate) {
      throw new TypeError(`days must be in calendar order; expected ${expectedDate}`);
    }

    if (!isInEmployment(day.date, input.joiningDate, input.exitDate)) {
      notEmployedDays += 1;
      continue;
    }

    if (day.attendance || day.approvedLeave?.status === "approved") attendanceOrLeaveRecords += 1;
    if (day.attendance?.lateMark) lateMarks += 1;

    // Weekly offs and store holidays are paid and never create LOP.
    if (day.weeklyOff || day.holiday) continue;
    employedWorkingDays += 1;

    const attendanceFraction = day.attendance
      ? attendanceUnpaidFraction(day.attendance.status)
      : 1;

    if (day.approvedLeave?.status === "approved") {
      const leaveFraction = day.approvedLeave.fraction;
      if (![0, 0.5, 1].includes(leaveFraction)) {
        throw new TypeError(`approved leave fraction for ${day.date} must be 0, 0.5, or 1`);
      }

      if (day.approvedLeave.payType === "unpaid") {
        unpaidHalfDays += Math.round(leaveFraction * 2);
      } else {
        // Paid leave covers its fraction; any uncovered absence/short attendance remains unpaid.
        unpaidHalfDays += Math.round(Math.max(0, attendanceFraction - leaveFraction) * 2);
      }
    } else {
      unpaidHalfDays += Math.round(attendanceFraction * 2);
      if (!day.attendance) {
        absenceWithoutLeave = true;
        absentDays += 1;
      } else if (day.attendance.status === "short") {
        absentDays += 1;
      } else if (day.attendance.status === "half_day") {
        absentDays += 0.5;
      }
    }
  }

  const unpaidDays = unpaidHalfDays / 2;
  const baseSalaryEarnedPaise = roundedRatio(
    input.monthlySalaryPaise,
    daysInMonth - notEmployedDays,
    daysInMonth,
  );
  const lopPaise = roundedRatio(input.monthlySalaryPaise, unpaidHalfDays, daysInMonth * 2);

  let approvedIncentivesPaise = 0;
  let fixedDeductionsPaise = 0;
  for (const entry of manualEntries) {
    if (entry.status !== "approved") continue;
    if (entry.kind === "incentive") approvedIncentivesPaise += entry.amountPaise;
    else fixedDeductionsPaise += entry.amountPaise;
  }

  let ruleIncentivesPaise = 0;
  let ruleDeductionsPaise = 0;
  const currentPeriod = periodKey(year, month);
  for (const rule of rules) {
    if (rule.scope !== "all employees" ||
        currentPeriod < rule.effectiveFrom || currentPeriod > rule.effectiveTo) continue;
    const metricValue = rule.metric === "late_marks" ? lateMarks : absentDays;
    if (!matches(metricValue, rule.condition.operator, rule.condition.threshold)) continue;
    const units = rule.calculation.type === "FIXED"
      ? 1
      : Math.max(0, metricValue - rule.condition.threshold);
    const amount = rule.calculation.amountPaise * units;
    assertMoney(amount, `calculated rule ${rule.id}`);
    if (rule.kind === "incentive") ruleIncentivesPaise += amount;
    else ruleDeductionsPaise += amount;
  }

  const baseLine: PayrollLine = {
    kind: "earning", code: "BASE_SALARY", label: "Base salary earned",
    amountPaise: baseSalaryEarnedPaise,
  };
  const lines: PayrollLine[] = [baseLine];
  if (approvedIncentivesPaise > 0) lines.push({
    kind: "earning", code: "APPROVED_INCENTIVES", label: "Approved incentives",
    amountPaise: approvedIncentivesPaise,
  });
  if (ruleIncentivesPaise > 0) lines.push({
    kind: "earning", code: "RULE_INCENTIVES", label: "Rule-based incentives",
    amountPaise: ruleIncentivesPaise,
  });
  if (lopPaise > 0) lines.push({
    kind: "deduction", code: "LOSS_OF_PAY", label: "Loss of pay",
    amountPaise: lopPaise,
  });
  if (fixedDeductionsPaise > 0) lines.push({
    kind: "deduction", code: "FIXED_DEDUCTIONS", label: "Fixed deductions",
    amountPaise: fixedDeductionsPaise,
  });
  if (ruleDeductionsPaise > 0) lines.push({
    kind: "deduction", code: "RULE_DEDUCTIONS", label: "Rule-based deductions",
    amountPaise: ruleDeductionsPaise,
  });

  const grossEarningsPaise = baseSalaryEarnedPaise + approvedIncentivesPaise + ruleIncentivesPaise;
  const totalDeductionsPaise = lopPaise + fixedDeductionsPaise + ruleDeductionsPaise;
  const difference = grossEarningsPaise - totalDeductionsPaise;
  const netPayPaise = Math.max(0, difference);
  const shortfallPaise = Math.max(0, -difference);

  const exceptions: PayrollException[] = [];
  if (absenceWithoutLeave) exceptions.push({
    code: "ABSENCE_WITHOUT_LEAVE",
    message: "One or more employed working days have no attendance or approved leave record.",
  });
  if (employedWorkingDays > 0 && attendanceOrLeaveRecords === 0) exceptions.push({
    code: "NO_ATTENDANCE_ALL_MONTH",
    message: "No attendance or approved leave records were found for the employed period.",
  });
  if (difference <= 0 && totalDeductionsPaise > 0) exceptions.push({
    code: "NET_PAY_ZERO",
    message: "Deductions meet or exceed gross earnings; net pay is zero.",
  });

  return {
    baseSalaryEarnedPaise,
    lopPaise,
    approvedIncentivesPaise,
    fixedDeductionsPaise,
    ruleIncentivesPaise,
    ruleDeductionsPaise,
    grossEarningsPaise,
    totalDeductionsPaise,
    netPayPaise,
    shortfallPaise,
    unpaidDays,
    notEmployedDays,
    lateMarks,
    absentDays,
    lines,
    exceptions,
  };
}
