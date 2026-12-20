# Engine review (20 December 2026)

The first engine (commit 922d001) was checked against the PayNest brief. Its arithmetic was correct
and 20 of the 21 numeric golden fixtures gave the right net pay (T19 counted a duplicate incentive
twice). It was replaced because it did not yet implement several rules in the brief:

1. Half-day unpaid leave with short or no attendance deducted 0.5 day instead of 1.
2. Rules supported only two metrics and two calculation types, with no caps, no percentage rules,
   no late minutes and no store-defined metrics; rules with any scope other than "all employees"
   were silently ignored; a fractional rule amount threw an error.
3. Payslip lines were lumped (one line for all rule deductions, one for all manual entries) instead
   of one line per rule and per entry, so the late-coming charge could not appear on its own line.
4. Late marks were counted on weekly offs and holidays; half-day attendance counted as absence.
5. `weeklyOffWeekday` was unused and weekly-off flags were trusted from the caller.
6. Output lacked paid-leave days, late minutes and days in month; only 3 of the 10 review flags
   existed; adjustments and the blocking "incomplete attendance" flag were missing.

Decisions to confirm with the project owner (also listed in README.md):
- A half-day leave covers one half; the other half follows attendance, for paid and unpaid leave alike.
- Attendance on a weekly off or holiday never creates unpaid time or a late mark.
- A record without a check-out counts as present provisionally and is a blocking flag.

The previous engine remains available in git history (commit 922d001).
