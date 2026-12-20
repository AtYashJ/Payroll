# @paynest/payroll-core

Pure TypeScript payroll calculation package. This package is being built
test-first from PayNest Project Handoff Brief v2.1.

## Current stage

The complete T1–T22 fixture catalogue and calculation-contract tests are
committed. The production calculation module is intentionally not implemented
yet. The suite is expected to be red until `src/index.ts` implements the
contract exercised by the tests.

## Run tests

From this directory:

```sh
npm install
npm test
```

## Test files

- `test/fixtures/golden-payroll.json`: full period inputs and expected results
  for T1–T22, including each calendar day, attendance/leave classification,
  rules, manual entries, exceptions, and lifecycle-boundary metadata.
- `test/golden-payroll.test.ts`: runs engine-applicable golden cases through
  `calculatePayroll` and checks totals and payslip-line reconciliation.
- `test/payroll-lines.test.ts`: checks LOP, approved/pending/rejected
  incentives, rule deductions, the worked example, shortfall and 31-day month.
- `test/payroll-properties.test.ts`: §13 properties against the engine output.
- `test/rounding.test.ts`: integer-paise half-up rounding contract.
- `test/fixtures/golden-payroll.json.test.ts`: shared fixture catalogue shape.

## Scope boundaries

The payroll engine is a pure function: no database, network, persistence or
finalization side effects.

- T19's engine input contains one stored manual entry after two submissions
  with the same idempotency key. The actual duplicate rejection belongs to the
  API/persistence test suite.
- T21 is a payroll lifecycle/API test, not a calculation test. The fixture
  preserves its required HTTP 409 and next-month adjustment behavior; it is
  explicitly marked for the lifecycle suite rather than being forced into the
  pure calculation function.

These boundaries preserve the architecture in the brief; they do not remove
either scenario from the shared golden fixture file.

## Money contract

All monetary values use integer paise. Floating-point money arithmetic is not
used. Each payslip line is rounded half-up to two decimal places exactly once.
Totals are sums of the rounded lines.

## Fixture policy

November 2026 and the listed amounts/rules are scenario inputs from §7.4, not
product defaults. Store policy values must never be invented or pre-filled.
