# @paynest/payroll-core

The PayNest payroll engine: one employee and one month in, payroll item and payslip lines out.
Pure functions. No database, no network, no clock. Money is integer paise.

## Run
    npm install
    npm test          # 50 tests: golden fixtures T1-T22, unit tests, property tests
    npm run typecheck

## Use
    import { calculatePayroll } from './src/index.ts';
    const result = calculatePayroll(input);   // see src/types.ts for PayrollInput / PayrollResult

## What it does
- Day-by-day classification (report section 7.1): not employed, leave, attendance, holiday, weekly off, absent.
- Base salary = round(S x (D - N) / D); loss of pay = round(S x U / D), with U counted in halves. No rounded daily rate is ever multiplied.
- Rule engine: 7 built-in metrics plus store-defined manual metrics; FIXED, PER_UNIT_ABOVE, PERCENT_OF_BASE, PERCENT_OF_METRIC; caps; scope (all, designation, employee); effective months.
- One payslip line per rule and per manual entry (the late-coming charge is its own line).
- Manual entries: duplicates with the same idempotency key count once; voided entries and other months are ignored; adjustments supported.
- Review flags (10) and one blocking flag, using only thresholds the store supplies. There are no built-in policy values.

## Notes on three rules the brief leaves open (confirm with the project owner)
1. Attendance on a weekly off or holiday never creates unpaid time and never counts as a late mark.
2. A half-day leave covers one half; the other half follows attendance (this applies to paid and unpaid leave alike).
3. An attendance record without a check-out is counted as present provisionally and raised as a blocking flag.

T21 (changes after finalization are rejected) is a database rule, covered by the schema tests, not an engine behaviour.
