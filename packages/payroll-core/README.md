# @paynest/payroll-core

Pure TypeScript payroll calculation package. This package is intentionally being
built test-first from PayNest Project Handoff Brief v2.1.

## Current stage

Tests and specification contracts only. The production payroll engine has not
been implemented yet.

## Test files

- `test/fixtures/golden-payroll.test.ts`: all T1–T22 expected results and
  scenario-level invariants from §7.4.
- `test/rounding.test.ts`: integer-only half-up arithmetic and payroll
  properties aligned with §5 decision D7 and §13.
- `test/payroll-lines.test.ts`: base salary, LOP, gross, deductions, net and
  worked example arithmetic from §7.2–§7.3.

## Money contract

All monetary values in tests use integer paise. No floating-point arithmetic
is used for money. Each payslip line is rounded half-up to two decimal places
once; totals are sums of rounded lines.

## Next test-first step

Expand each T1–T22 row into complete input fixtures (employment dates,
calendar, daily attendance and leave, rules and manual entries), then connect
those fixtures to the eventual pure calculation function. Do not invent store
policy defaults: values used by a scenario must be explicit fixture inputs.

## Specification notes

T21 is a finalization/immutability behavior, not a payroll net-pay calculation.
The engine-level contract will represent the calculation behavior; the API's
HTTP 409 response is asserted at the API layer when that layer exists.
