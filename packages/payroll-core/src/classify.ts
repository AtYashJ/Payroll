import { assertFirstOfMonth, daysInMonth, monthDates, weekday } from './dates.js';
import type { AttendanceDay, LeaveDay } from './types.js';

/**
 * Day-by-day classification (report section 7.1). The first matching rule wins:
 *  1. outside employment                  -> not employed
 *  2. approved leave                      -> paid or unpaid per leave type
 *  3. attendance record                   -> present 0 / half-day 0.5 / short 1 unpaid
 *  4. store holiday                       -> paid
 *  5. weekly off                          -> paid
 *  6. otherwise                           -> absent without leave, 1 unpaid day
 * Clarifications:
 *  - Attendance on a holiday or weekly off never creates unpaid time (the day is paid
 *    anyway); it is "worked on an off day" and earns nothing extra in v1.
 *  - A half-day leave covers one half; the other half follows attendance: present or
 *    half-day attendance leaves it paid, short attendance or no attendance makes that
 *    half unpaid.
 *  - An 'incomplete' record (no check-out) is counted as present provisionally and
 *    reported as a blocking item.
 * All day counts are kept in halves so that 0.5 never needs floating point.
 */
export interface Classification {
  daysInMonth: number;
  notEmployedDays: number;
  unpaidHalves: number;
  paidLeaveHalves: number;
  unpaidLeaveHalves: number;
  absentHalves: number;
  presentHalves: number;
  halfDayCount: number;
  /** employed days that are neither a holiday nor the weekly off */
  workingDays: number;
  lateMarks: number;
  lateMinutes: number;
  attendanceRecords: number;
  leaveRecords: number;
  absentDates: string[];
  incompleteDates: string[];
}

export interface ClassifyInput {
  period: string;
  joiningDate: string;
  exitDate: string | null;
  weeklyOffDow: number;
  holidays: string[];
  attendance: AttendanceDay[];
  leaveDays: LeaveDay[];
}

function uniqueByDate<T extends { date: string }>(rows: T[], label: string, dates: Set<string>): Map<string, T> {
  const map = new Map<string, T>();
  for (const r of rows) {
    if (!dates.has(r.date)) throw new Error(`${label} date ${r.date} is outside the month`);
    if (map.has(r.date)) throw new Error(`duplicate ${label} for ${r.date}`);
    map.set(r.date, r);
  }
  return map;
}

export function classifyMonth(input: ClassifyInput): Classification {
  assertFirstOfMonth(input.period);
  if (!Number.isInteger(input.weeklyOffDow) || input.weeklyOffDow < 0 || input.weeklyOffDow > 6) {
    throw new Error('weeklyOffDow must be 0..6');
  }
  const dates = monthDates(input.period);
  const dateSet = new Set(dates);
  const att = uniqueByDate(input.attendance, 'attendance', dateSet);
  const leave = uniqueByDate(input.leaveDays, 'leave day', dateSet);
  const holidays = new Set(input.holidays);

  const c: Classification = {
    daysInMonth: daysInMonth(input.period),
    notEmployedDays: 0,
    unpaidHalves: 0,
    paidLeaveHalves: 0,
    unpaidLeaveHalves: 0,
    absentHalves: 0,
    presentHalves: 0,
    halfDayCount: 0,
    workingDays: 0,
    lateMarks: 0,
    lateMinutes: 0,
    attendanceRecords: 0,
    leaveRecords: 0,
    absentDates: [],
    incompleteDates: [],
  };

  const countLate = (a: AttendanceDay) => {
    if (a.lateMinutes > 0) {
      c.lateMarks += 1;
      c.lateMinutes += a.lateMinutes;
    }
  };

  for (const date of dates) {
    if (date < input.joiningDate || (input.exitDate !== null && date > input.exitDate)) {
      c.notEmployedDays += 1;
      continue;
    }
    const isHoliday = holidays.has(date);
    const isWeeklyOff = weekday(date) === input.weeklyOffDow;
    const isOff = isHoliday || isWeeklyOff;
    if (!isOff) c.workingDays += 1;

    const lv = leave.get(date);
    const at = att.get(date);
    if (at) c.attendanceRecords += 1;
    if (lv) c.leaveRecords += 1;

    // 2. approved leave
    if (lv) {
      if (lv.fraction === 1) {
        if (lv.isPaid) c.paidLeaveHalves += 2;
        else {
          c.unpaidHalves += 2;
          c.unpaidLeaveHalves += 2;
        }
        continue;
      }
      // half-day leave: this half
      if (lv.isPaid) c.paidLeaveHalves += 1;
      else {
        c.unpaidHalves += 1;
        c.unpaidLeaveHalves += 1;
      }
      // the other half follows attendance
      if (!at) {
        c.unpaidHalves += 1;
        c.absentHalves += 1;
        c.absentDates.push(date);
      } else {
        if (at.status === 'short') {
          c.unpaidHalves += 1;
          c.absentHalves += 1;
        } else if (at.status === 'present' || at.status === 'incomplete') c.presentHalves += 1;
        if (at.status === 'incomplete') c.incompleteDates.push(date);
        countLate(at);
      }
      continue;
    }

    // 3. attendance
    if (at) {
      if (at.status === 'incomplete') c.incompleteDates.push(date);
      if (isOff) continue; // worked on an off day: paid anyway, no late mark, nothing extra
      switch (at.status) {
        case 'present':
        case 'incomplete':
          c.presentHalves += 2;
          break;
        case 'half_day':
          c.presentHalves += 1;
          c.unpaidHalves += 1;
          c.halfDayCount += 1;
          break;
        case 'short':
          c.unpaidHalves += 2;
          c.absentHalves += 2;
          break;
      }
      countLate(at);
      continue;
    }

    // 4 and 5. holiday or weekly off: paid
    if (isOff) continue;

    // 6. absent without leave
    c.unpaidHalves += 2;
    c.absentHalves += 2;
    c.absentDates.push(date);
  }
  return c;
}
