-- =====================================================================
-- PayNest database schema  (PostgreSQL 16)
-- Matches: Revised Project Report v2.0  (25 tables)
--
-- Conventions
--   * UUID primary keys. Money is NUMERIC(12,2). Times are TIMESTAMPTZ.
--   * No policy defaults: store-policy columns have NO DEFAULT and stay
--     NULL until a head manager enters and confirms them.
--   * Tenancy: every store-level table carries store_id; children use
--     composite foreign keys (store_id, id) so a row can never point at
--     another store's row. Row-level security is the second wall.
--   * Finalized payroll, payslips, the audit log and the leave ledger
--     cannot be changed (triggers).
-- Run as the schema owner:  psql -v ON_ERROR_STOP=1 -f paynest_schema.sql
-- =====================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;   -- exclusion constraints

-- ---------------------------------------------------------------------
-- 1. ENUM TYPES
-- ---------------------------------------------------------------------
CREATE TYPE user_role         AS ENUM ('head_manager', 'store_manager', 'employee');
CREATE TYPE record_status     AS ENUM ('active', 'inactive');
CREATE TYPE correction_status AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE leave_status      AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
CREATE TYPE ledger_entry_type AS ENUM ('allocation', 'usage', 'reversal', 'adjustment', 'carry_forward');
CREATE TYPE rule_kind         AS ENUM ('incentive', 'deduction');
CREATE TYPE rule_scope        AS ENUM ('all', 'designation', 'employee');
CREATE TYPE rule_operator     AS ENUM ('=', '<>', '<', '<=', '>', '>=');
CREATE TYPE rule_calc         AS ENUM ('fixed', 'per_unit_above', 'percent_of_base', 'percent_of_metric');
CREATE TYPE entry_kind        AS ENUM ('incentive', 'deduction', 'adjustment_add', 'adjustment_deduct');
CREATE TYPE run_status        AS ENUM ('scheduled', 'calculated', 'needs_attention', 'finalized');
CREATE TYPE item_review       AS ENUM ('cleared', 'flagged', 'acknowledged');
CREATE TYPE line_type         AS ENUM ('earning', 'deduction');
CREATE TYPE line_source       AS ENUM ('system', 'rule', 'entry', 'leave', 'adjustment');
CREATE TYPE issue_status      AS ENUM ('open', 'in_review', 'resolved');
CREATE TYPE issue_resolution  AS ENUM ('no_change', 'adjustment');
CREATE TYPE day_status        AS ENUM ('present', 'half_day', 'short', 'incomplete');
CREATE TYPE attendance_source AS ENUM ('self', 'correction', 'manager_entry');

-- ---------------------------------------------------------------------
-- 2. TENANCY AND ACCESS   (6 tables)
-- ---------------------------------------------------------------------
CREATE TABLE organization (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE store (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organization(id),
  name             text NOT NULL,
  address          text,
  timezone         text NOT NULL,                 -- entered by a head manager, no default
  status           record_status NOT NULL DEFAULT 'active',
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE TABLE user_account (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES organization(id),
  store_id              uuid,                     -- NULL for head managers
  role                  user_role NOT NULL,
  login_id              text NOT NULL,
  password_hash         text NOT NULL,            -- argon2id hash, never plain text
  must_change_password  boolean NOT NULL DEFAULT true,
  status                record_status NOT NULL DEFAULT 'active',
  failed_attempts       int NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, store_id) REFERENCES store (organization_id, id),
  UNIQUE (store_id, id),
  CHECK ((role = 'head_manager' AND store_id IS NULL)
      OR (role <> 'head_manager' AND store_id IS NOT NULL))
);
CREATE UNIQUE INDEX user_account_login_uq ON user_account (lower(login_id));
-- exactly one active store manager per store
CREATE UNIQUE INDEX one_active_store_manager_uq ON user_account (store_id)
  WHERE role = 'store_manager' AND status = 'active';

CREATE TABLE session (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            inet,
  user_agent    text
);

CREATE TABLE login_attempt (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  login_id      text NOT NULL,
  succeeded     boolean NOT NULL,
  ip            inet,
  attempted_at  timestamptz NOT NULL DEFAULT now()
);

-- Store settings are versioned by effective month: an edit creates a new row
-- that applies from the next month; finalized months keep the row they used.
-- Every policy column is NULL until entered, and a section can only be
-- marked confirmed once its values exist (checks below).
CREATE TABLE store_settings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES store(id),
  effective_from  date NOT NULL CHECK (extract(day FROM effective_from) = 1),

  -- Section 1: attendance (head manager)
  shift_start              time,
  grace_minutes            int CHECK (grace_minutes >= 0),
  full_day_min_minutes     int CHECK (full_day_min_minutes > 0),
  half_day_min_minutes     int CHECK (half_day_min_minutes > 0),
  correction_window_days   int CHECK (correction_window_days >= 0),
  weekly_off_dow           smallint CHECK (weekly_off_dow BETWEEN 0 AND 6),  -- 0 = Sunday
  attendance_confirmed_at  timestamptz,
  attendance_confirmed_by  uuid REFERENCES user_account(id),

  -- Section 2: holiday calendar (head manager)
  holidays_confirmed_at    timestamptz,
  holidays_confirmed_by    uuid REFERENCES user_account(id),

  -- Section 3: leave (head manager)
  leave_year_start_month   smallint CHECK (leave_year_start_month BETWEEN 1 AND 12),
  backdating_limit_days    int CHECK (backdating_limit_days >= 0),
  min_staffing             int CHECK (min_staffing >= 0),          -- optional warning level
  leave_confirmed_at       timestamptz,
  leave_confirmed_by       uuid REFERENCES user_account(id),

  -- Section 4: payroll date, review flags, rules (head manager)
  payroll_day                 smallint CHECK (payroll_day BETWEEN 1 AND 28),
  review_change_percent       numeric(5,2) CHECK (review_change_percent > 0),
  manual_entry_review_amount  numeric(12,2) CHECK (manual_entry_review_amount >= 0),  -- optional
  deduction_cap_percent       numeric(5,2) CHECK (deduction_cap_percent BETWEEN 0 AND 100),  -- optional
  rules_confirmed_at          timestamptz,
  rules_confirmed_by          uuid REFERENCES user_account(id),

  -- Section 5: employees and salaries (store manager)
  employees_confirmed_at   timestamptz,
  employees_confirmed_by   uuid REFERENCES user_account(id),

  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, effective_from),

  CHECK ((attendance_confirmed_at IS NULL) = (attendance_confirmed_by IS NULL)),
  CHECK ((holidays_confirmed_at   IS NULL) = (holidays_confirmed_by   IS NULL)),
  CHECK ((leave_confirmed_at      IS NULL) = (leave_confirmed_by      IS NULL)),
  CHECK ((rules_confirmed_at      IS NULL) = (rules_confirmed_by      IS NULL)),
  CHECK ((employees_confirmed_at  IS NULL) = (employees_confirmed_by  IS NULL)),

  CHECK (attendance_confirmed_at IS NULL OR (
        shift_start IS NOT NULL AND grace_minutes IS NOT NULL
    AND full_day_min_minutes IS NOT NULL AND half_day_min_minutes IS NOT NULL
    AND correction_window_days IS NOT NULL AND weekly_off_dow IS NOT NULL
    AND half_day_min_minutes <= full_day_min_minutes)),
  CHECK (leave_confirmed_at IS NULL OR (
        leave_year_start_month IS NOT NULL AND backdating_limit_days IS NOT NULL)),
  CHECK (rules_confirmed_at IS NULL OR (
        payroll_day IS NOT NULL AND review_change_percent IS NOT NULL))
);

CREATE VIEW store_setup_status WITH (security_invoker = true) AS
SELECT id AS settings_id, store_id, effective_from,
       (attendance_confirmed_at IS NOT NULL AND holidays_confirmed_at IS NOT NULL
        AND leave_confirmed_at IS NOT NULL AND rules_confirmed_at IS NOT NULL
        AND employees_confirmed_at IS NOT NULL) AS payroll_unlocked
FROM store_settings;

-- ---------------------------------------------------------------------
-- 3. PEOPLE   (2 tables)
-- ---------------------------------------------------------------------
CREATE TABLE employee (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES store(id),
  user_id        uuid NOT NULL UNIQUE,
  emp_code       text NOT NULL,
  full_name      text NOT NULL,
  phone          text,
  designation    text NOT NULL,
  joining_date   date NOT NULL,
  exit_date      date,
  weekly_off_dow smallint NOT NULL CHECK (weekly_off_dow BETWEEN 0 AND 6),
  status         record_status NOT NULL DEFAULT 'active',
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, id),
  UNIQUE (store_id, emp_code),
  FOREIGN KEY (store_id, user_id) REFERENCES user_account (store_id, id),
  CHECK (exit_date IS NULL OR exit_date >= joining_date)
);

CREATE TABLE salary_structure (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL,
  employee_id     uuid NOT NULL,
  monthly_salary  numeric(12,2) NOT NULL CHECK (monthly_salary > 0),
  effective_from  date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  effective_to    date CHECK (effective_to IS NULL OR extract(day FROM effective_to) = 1),  -- exclusive
  set_by          uuid NOT NULL REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  -- salary periods of one employee may not overlap
  EXCLUDE USING gist (employee_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&)
);

-- ---------------------------------------------------------------------
-- 4. CALENDAR   (1 table)
-- ---------------------------------------------------------------------
CREATE TABLE holiday (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES store(id),
  holiday_date  date NOT NULL,
  name          text NOT NULL,
  UNIQUE (store_id, holiday_date)
);

-- ---------------------------------------------------------------------
-- 5. ATTENDANCE   (2 tables)
-- ---------------------------------------------------------------------
CREATE TABLE attendance_day (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL,
  employee_id     uuid NOT NULL,
  work_date       date NOT NULL,
  check_in_at     timestamptz NOT NULL,          -- server time
  check_out_at    timestamptz,
  source          attendance_source NOT NULL,
  late_minutes    int NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  worked_minutes  int CHECK (worked_minutes >= 0),
  day_status      day_status NOT NULL,
  client_ip       inet,
  user_agent      text,
  edited_by       uuid REFERENCES user_account(id),
  edit_reason     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  UNIQUE (employee_id, work_date),               -- one record per employee per day
  CHECK (check_out_at IS NULL OR check_out_at > check_in_at),
  CHECK ((day_status = 'incomplete') = (check_out_at IS NULL)),
  CHECK (source = 'self' OR edit_reason IS NOT NULL)
);

CREATE TABLE attendance_correction (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id            uuid NOT NULL,
  employee_id         uuid NOT NULL,
  work_date           date NOT NULL,
  proposed_check_in   timestamptz NOT NULL,
  proposed_check_out  timestamptz,
  reason              text NOT NULL,
  status              correction_status NOT NULL DEFAULT 'pending',
  requested_at        timestamptz NOT NULL DEFAULT now(),
  decided_by          uuid REFERENCES user_account(id),
  decided_at          timestamptz,
  decision_note       text,
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  CHECK (proposed_check_out IS NULL OR proposed_check_out > proposed_check_in),
  CHECK (status = 'pending' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_pending_correction_uq
  ON attendance_correction (employee_id, work_date) WHERE status = 'pending';

-- ---------------------------------------------------------------------
-- 6. LEAVE   (4 tables)  - every request is decided by a manager
-- ---------------------------------------------------------------------
CREATE TABLE leave_type (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id             uuid NOT NULL REFERENCES store(id),
  name                 text NOT NULL,
  is_paid              boolean NOT NULL,
  yearly_quota         numeric(5,1) NOT NULL CHECK (yearly_quota >= 0),
  half_day_allowed     boolean NOT NULL,
  carry_forward_limit  numeric(5,1) NOT NULL CHECK (carry_forward_limit >= 0),
  effective_from       date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  status               record_status NOT NULL DEFAULT 'active',
  UNIQUE (store_id, id),
  UNIQUE (store_id, name, effective_from)
);

CREATE TABLE leave_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL,
  employee_id    uuid NOT NULL,
  leave_type_id  uuid NOT NULL,
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  half_day       boolean NOT NULL,
  reason         text NOT NULL,
  status         leave_status NOT NULL DEFAULT 'pending',
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid REFERENCES user_account(id),
  decided_at     timestamptz,
  decision_note  text,
  FOREIGN KEY (store_id, employee_id)   REFERENCES employee (store_id, id),
  FOREIGN KEY (store_id, leave_type_id) REFERENCES leave_type (store_id, id),
  UNIQUE (store_id, id),
  CHECK (end_date >= start_date),
  CHECK (NOT half_day OR start_date = end_date),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  -- an employee cannot have overlapping pending/approved requests
  EXCLUDE USING gist (employee_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
    WHERE (status IN ('pending', 'approved'))
);

-- one row per working day covered by an approved request
CREATE TABLE leave_day (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL,
  request_id   uuid NOT NULL,
  employee_id  uuid NOT NULL,
  leave_date   date NOT NULL,
  fraction     numeric(2,1) NOT NULL CHECK (fraction IN (0.5, 1.0)),
  is_paid      boolean NOT NULL,                  -- snapshot of the leave type at approval
  FOREIGN KEY (store_id, request_id)  REFERENCES leave_request (store_id, id),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  UNIQUE (request_id, leave_date)
);

-- append-only balance ledger; balance = SUM(days)
CREATE TABLE leave_ledger (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL,
  employee_id     uuid NOT NULL,
  leave_type_id   uuid NOT NULL,
  leave_year      int NOT NULL,
  entry_type      ledger_entry_type NOT NULL,
  days            numeric(5,1) NOT NULL CHECK (days <> 0),   -- signed
  ref_request_id  uuid,
  note            text,
  created_by      uuid REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, employee_id)    REFERENCES employee (store_id, id),
  FOREIGN KEY (store_id, leave_type_id)  REFERENCES leave_type (store_id, id),
  FOREIGN KEY (store_id, ref_request_id) REFERENCES leave_request (store_id, id)
);

-- ---------------------------------------------------------------------
-- 7. PAYROLL   (3 tables)
-- ---------------------------------------------------------------------
CREATE TABLE payroll_run (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id                uuid NOT NULL REFERENCES store(id),
  period                  date NOT NULL CHECK (extract(day FROM period) = 1),
  status                  run_status NOT NULL DEFAULT 'scheduled',
  is_held                 boolean NOT NULL DEFAULT false,
  settings_id             uuid REFERENCES store_settings(id),   -- settings version used
  engine_version          text,
  calculation_started_at  timestamptz,
  calculated_at           timestamptz,
  finalized_at            timestamptz,
  finalized_by            uuid REFERENCES user_account(id),     -- NULL when automatic
  finalized_mode          text CHECK (finalized_mode IN ('auto', 'head_manager')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, period),                                    -- one run per store-month
  UNIQUE (store_id, id),
  CHECK ((status = 'finalized') = (finalized_at IS NOT NULL)),
  CHECK (status <> 'finalized' OR finalized_mode IS NOT NULL)
);

CREATE TABLE payroll_item (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id           uuid NOT NULL,
  run_id             uuid NOT NULL,
  employee_id        uuid NOT NULL,
  monthly_salary     numeric(12,2) NOT NULL CHECK (monthly_salary >= 0),
  days_in_month      smallint NOT NULL CHECK (days_in_month BETWEEN 28 AND 31),
  days_not_employed  numeric(4,1) NOT NULL CHECK (days_not_employed >= 0),
  unpaid_days        numeric(4,1) NOT NULL CHECK (unpaid_days >= 0),
  paid_leave_days    numeric(4,1) NOT NULL CHECK (paid_leave_days >= 0),
  late_marks         int NOT NULL CHECK (late_marks >= 0),
  late_minutes       int NOT NULL CHECK (late_minutes >= 0),
  base_earned        numeric(12,2) NOT NULL CHECK (base_earned >= 0),
  incentives_total   numeric(12,2) NOT NULL CHECK (incentives_total >= 0),
  gross              numeric(12,2) NOT NULL,
  deductions_total   numeric(12,2) NOT NULL CHECK (deductions_total >= 0),
  net                numeric(12,2) NOT NULL,
  shortfall          numeric(12,2) NOT NULL CHECK (shortfall >= 0),  -- amount floored at zero
  review_status      item_review NOT NULL,
  flags              jsonb NOT NULL DEFAULT '[]'::jsonb,
  acknowledged_by    uuid REFERENCES user_account(id),
  acknowledged_at    timestamptz,
  approval_required  boolean NOT NULL,                 -- true for store managers' own payroll
  approved_by        uuid REFERENCES user_account(id),
  approved_at        timestamptz,
  calc_snapshot      jsonb NOT NULL,                   -- inputs, rule versions, engine version
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, run_id)      REFERENCES payroll_run (store_id, id),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  UNIQUE (run_id, employee_id),
  UNIQUE (store_id, id),
  -- arithmetic invariants enforced by the database
  CHECK (gross = base_earned + incentives_total),
  CHECK (net = GREATEST(0, gross - deductions_total)),
  CHECK (shortfall = GREATEST(0, deductions_total - gross)),
  CHECK (unpaid_days + days_not_employed <= days_in_month),
  CHECK (review_status <> 'acknowledged' OR acknowledged_by IS NOT NULL)
);

CREATE TABLE payroll_line (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL,
  item_id      uuid NOT NULL,
  line_type    line_type NOT NULL,
  code         text NOT NULL,                  -- base_salary, loss_of_pay, late_coming, ...
  description  text NOT NULL,
  amount       numeric(12,2) NOT NULL CHECK (amount >= 0),   -- sign comes from line_type
  source_type  line_source NOT NULL,
  source_id    uuid,                           -- rule / entry / leave request that produced it
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,           -- rule version, units, rate
  sort_order   smallint NOT NULL,
  FOREIGN KEY (store_id, item_id) REFERENCES payroll_item (store_id, id)
);
-- a rule or entry produces at most one line per payroll item
CREATE UNIQUE INDEX payroll_line_source_uq ON payroll_line (item_id, source_type, source_id)
  WHERE source_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 8. RULES AND INPUTS   (4 tables)
-- ---------------------------------------------------------------------
CREATE TABLE pay_rule (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id           uuid NOT NULL REFERENCES store(id),
  kind               rule_kind NOT NULL,
  name               text NOT NULL,
  scope_type         rule_scope NOT NULL,
  scope_designation  text,
  scope_employee_id  uuid,
  metric             text NOT NULL,            -- built-in metric or a store-defined key
  operator           rule_operator NOT NULL,
  threshold          numeric(14,2) NOT NULL,
  calc_type          rule_calc NOT NULL,
  amount             numeric(12,2) CHECK (amount > 0),
  percent            numeric(7,4) CHECK (percent > 0),
  cap                numeric(12,2) CHECK (cap > 0),
  priority           int NOT NULL,
  effective_from     date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  effective_to       date CHECK (effective_to IS NULL OR extract(day FROM effective_to) = 1),
  status             record_status NOT NULL DEFAULT 'active',
  created_by         uuid NOT NULL REFERENCES user_account(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, id),
  FOREIGN KEY (store_id, scope_employee_id) REFERENCES employee (store_id, id),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  CHECK ((scope_type = 'all'         AND scope_designation IS NULL     AND scope_employee_id IS NULL)
      OR (scope_type = 'designation' AND scope_designation IS NOT NULL AND scope_employee_id IS NULL)
      OR (scope_type = 'employee'    AND scope_employee_id IS NOT NULL AND scope_designation IS NULL)),
  CHECK ((calc_type IN ('fixed', 'per_unit_above')            AND amount  IS NOT NULL AND percent IS NULL)
      OR (calc_type IN ('percent_of_base', 'percent_of_metric') AND percent IS NOT NULL AND amount  IS NULL))
);

-- manual one-off incentives, deductions and adjustments
CREATE TABLE pay_entry (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id                uuid NOT NULL,
  employee_id             uuid NOT NULL,
  kind                    entry_kind NOT NULL,
  period                  date NOT NULL CHECK (extract(day FROM period) = 1),
  amount                  numeric(12,2) NOT NULL CHECK (amount > 0),
  reason                  text NOT NULL,
  status                  record_status NOT NULL DEFAULT 'active',   -- inactive = voided
  source_payroll_item_id  uuid,                -- the finalized item an adjustment corrects
  idempotency_key         text NOT NULL,
  created_by              uuid NOT NULL REFERENCES user_account(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  FOREIGN KEY (store_id, source_payroll_item_id) REFERENCES payroll_item (store_id, id),
  UNIQUE (store_id, id),
  UNIQUE (store_id, idempotency_key),          -- duplicate submissions are rejected
  CHECK (kind NOT IN ('adjustment_add', 'adjustment_deduct') OR source_payroll_item_id IS NOT NULL)
);

CREATE TABLE metric_definition (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id  uuid NOT NULL REFERENCES store(id),
  key       text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  label     text NOT NULL,
  unit      text,
  UNIQUE (store_id, key),
  CHECK (key NOT IN ('absent_days', 'unpaid_leave_days', 'late_marks', 'late_minutes',
                     'half_days', 'present_days', 'attendance_percent'))
);

CREATE TABLE employee_metric (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL,
  employee_id  uuid NOT NULL,
  period       date NOT NULL CHECK (extract(day FROM period) = 1),
  metric_key   text NOT NULL,
  value        numeric(14,2) NOT NULL,
  entered_by   uuid NOT NULL REFERENCES user_account(id),
  entered_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, employee_id) REFERENCES employee (store_id, id),
  FOREIGN KEY (store_id, metric_key)  REFERENCES metric_definition (store_id, key),
  UNIQUE (employee_id, period, metric_key)
);

-- ---------------------------------------------------------------------
-- 9. PAYSLIPS   (2 tables)
-- ---------------------------------------------------------------------
CREATE TABLE payslip (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL,
  payroll_item_id  uuid NOT NULL UNIQUE,       -- one payslip per payroll item
  payslip_no       text NOT NULL,
  snapshot         jsonb NOT NULL,             -- everything shown on the payslip
  content_hash     text NOT NULL,
  generated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, payroll_item_id) REFERENCES payroll_item (store_id, id),
  UNIQUE (store_id, payslip_no),
  UNIQUE (store_id, id)
);

CREATE TABLE payslip_issue (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id            uuid NOT NULL,
  payslip_id          uuid NOT NULL,
  raised_by           uuid NOT NULL REFERENCES user_account(id),
  message             text NOT NULL,
  status              issue_status NOT NULL DEFAULT 'open',
  resolution          issue_resolution,
  resolution_note     text,
  adjustment_entry_id uuid,
  raised_at           timestamptz NOT NULL DEFAULT now(),
  resolved_by         uuid REFERENCES user_account(id),
  resolved_at         timestamptz,
  FOREIGN KEY (store_id, payslip_id) REFERENCES payslip (store_id, id),
  FOREIGN KEY (store_id, adjustment_entry_id) REFERENCES pay_entry (store_id, id),
  CHECK (status <> 'resolved' OR (resolution IS NOT NULL AND resolved_by IS NOT NULL
                                  AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL)),
  CHECK (resolution IS DISTINCT FROM 'adjustment' OR adjustment_entry_id IS NOT NULL)
);

-- ---------------------------------------------------------------------
-- 10. AUDIT   (1 table, append-only)
-- ---------------------------------------------------------------------
CREATE TABLE audit_log (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  uuid REFERENCES organization(id),
  store_id         uuid REFERENCES store(id),
  actor_id         uuid REFERENCES user_account(id),
  actor_role       text,
  action           text NOT NULL,
  entity           text NOT NULL,
  entity_id        uuid,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,   -- before / after summary
  ip               inet,
  at               timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 11. INDEXES
-- ---------------------------------------------------------------------
CREATE INDEX employee_store_status_ix   ON employee (store_id, status);
CREATE INDEX attendance_store_date_ix   ON attendance_day (store_id, work_date);
CREATE INDEX leave_day_employee_ix      ON leave_day (employee_id, leave_date);
CREATE INDEX leave_ledger_balance_ix    ON leave_ledger (employee_id, leave_type_id, leave_year);
CREATE INDEX payroll_item_review_ix     ON payroll_item (run_id, review_status);
CREATE INDEX payroll_line_item_ix       ON payroll_line (item_id);
CREATE INDEX pay_entry_employee_ix      ON pay_entry (employee_id, period);
CREATE INDEX payslip_issue_status_ix    ON payslip_issue (store_id, status);
CREATE INDEX audit_store_time_ix        ON audit_log (store_id, at DESC);

-- ---------------------------------------------------------------------
-- 12. TRIGGERS AND GUARD FUNCTIONS
-- ---------------------------------------------------------------------

-- 12.1 Append-only tables
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;

CREATE TRIGGER audit_log_append_only    BEFORE UPDATE OR DELETE ON audit_log    FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER leave_ledger_append_only BEFORE UPDATE OR DELETE ON leave_ledger FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER login_attempt_append_only BEFORE UPDATE OR DELETE ON login_attempt FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payslip_immutable        BEFORE UPDATE OR DELETE ON payslip      FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- 12.2 Payroll run: allowed status changes, and nothing changes once finalized
CREATE FUNCTION guard_payroll_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'finalized' THEN
      RAISE EXCEPTION 'finalized payroll cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'finalized' THEN
    RAISE EXCEPTION 'finalized payroll is immutable; post an adjustment in a later month';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status::text || '>' || NEW.status::text) = ANY (ARRAY[
       'scheduled>calculated', 'scheduled>needs_attention',
       'calculated>needs_attention', 'needs_attention>calculated',
       'calculated>finalized'])) THEN
    RAISE EXCEPTION 'illegal payroll status change % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

-- 12.3 Finalization checks (fires after the guard because of its name)
CREATE FUNCTION verify_run_finalizable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bad int;
  tz  text;
  month_range daterange := daterange(NEW.period, (NEW.period + interval '1 month')::date, '[)');
BEGIN
  IF NEW.is_held THEN
    RAISE EXCEPTION 'run is on hold';
  END IF;

  SELECT timezone INTO tz FROM store WHERE id = NEW.store_id;
  IF (now() AT TIME ZONE tz)::date < (NEW.period + interval '1 month')::date THEN
    RAISE EXCEPTION 'the month has not ended yet';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM store_settings s
                 WHERE s.id = NEW.settings_id AND s.store_id = NEW.store_id
                   AND s.attendance_confirmed_at IS NOT NULL AND s.holidays_confirmed_at IS NOT NULL
                   AND s.leave_confirmed_at IS NOT NULL AND s.rules_confirmed_at IS NOT NULL
                   AND s.employees_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'store setup is not complete';
  END IF;

  SELECT count(*) INTO bad FROM leave_request r
   WHERE r.store_id = NEW.store_id AND r.status = 'pending'
     AND daterange(r.start_date, r.end_date, '[]') && month_range;
  IF bad > 0 THEN RAISE EXCEPTION '% pending leave requests in the month', bad; END IF;

  SELECT count(*) INTO bad FROM attendance_correction c
   WHERE c.store_id = NEW.store_id AND c.status = 'pending' AND c.work_date <@ month_range;
  IF bad > 0 THEN RAISE EXCEPTION '% pending attendance corrections in the month', bad; END IF;

  SELECT count(*) INTO bad FROM attendance_day a
   WHERE a.store_id = NEW.store_id AND a.day_status = 'incomplete' AND a.work_date <@ month_range;
  IF bad > 0 THEN RAISE EXCEPTION '% incomplete attendance records in the month', bad; END IF;

  SELECT count(*) INTO bad FROM payroll_item WHERE run_id = NEW.id AND review_status = 'flagged';
  IF bad > 0 THEN RAISE EXCEPTION '% flagged items still open', bad; END IF;

  SELECT count(*) INTO bad FROM payroll_item
   WHERE run_id = NEW.id AND approval_required AND approved_by IS NULL;
  IF bad > 0 THEN RAISE EXCEPTION '% store-manager payrolls still need head-manager approval', bad; END IF;

  SELECT count(*) INTO bad FROM payroll_item i
   WHERE i.run_id = NEW.id
     AND ( (SELECT COALESCE(sum(l.amount), 0) FROM payroll_line l
             WHERE l.item_id = i.id AND l.line_type = 'earning')   <> i.gross
        OR (SELECT COALESCE(sum(l.amount), 0) FROM payroll_line l
             WHERE l.item_id = i.id AND l.line_type = 'deduction') <> i.deductions_total );
  IF bad > 0 THEN RAISE EXCEPTION '% payroll items whose lines do not add up', bad; END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER a_guard_payroll_run
  BEFORE UPDATE OR DELETE ON payroll_run FOR EACH ROW EXECUTE FUNCTION guard_payroll_run();
CREATE TRIGGER b_verify_run_finalizable
  BEFORE UPDATE OF status ON payroll_run FOR EACH ROW
  WHEN (NEW.status = 'finalized' AND OLD.status IS DISTINCT FROM 'finalized')
  EXECUTE FUNCTION verify_run_finalizable();

-- 12.4 Items and lines of a finalized run are frozen
CREATE FUNCTION guard_run_children() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r  uuid;
  st run_status;
BEGIN
  IF TG_TABLE_NAME = 'payroll_item' THEN
    IF TG_OP = 'DELETE' THEN r := OLD.run_id; ELSE r := NEW.run_id; END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN
      SELECT run_id INTO r FROM payroll_item WHERE id = OLD.item_id;
    ELSE
      SELECT run_id INTO r FROM payroll_item WHERE id = NEW.item_id;
    END IF;
  END IF;
  SELECT status INTO st FROM payroll_run WHERE id = r;
  IF st = 'finalized' THEN
    RAISE EXCEPTION 'payroll is finalized; post an adjustment in a later month';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER payroll_item_frozen BEFORE INSERT OR UPDATE OR DELETE ON payroll_item
  FOR EACH ROW EXECUTE FUNCTION guard_run_children();
CREATE TRIGGER payroll_line_frozen BEFORE INSERT OR UPDATE OR DELETE ON payroll_line
  FOR EACH ROW EXECUTE FUNCTION guard_run_children();

-- 12.5 Source records of a finalized month become read-only
CREATE FUNCTION is_month_finalized(p_store uuid, p_date date) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM payroll_run
                 WHERE store_id = p_store
                   AND period = date_trunc('month', p_date)::date
                   AND status = 'finalized')
$$;

CREATE FUNCTION guard_closed_month() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text := TG_ARGV[0];
  d   date;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    d := (to_jsonb(OLD) ->> col)::date;
    IF is_month_finalized(OLD.store_id, d) THEN
      RAISE EXCEPTION '% is closed for the finalized month of %', TG_TABLE_NAME, d;
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    d := (to_jsonb(NEW) ->> col)::date;
    IF is_month_finalized(NEW.store_id, d) THEN
      RAISE EXCEPTION '% is closed for the finalized month of %', TG_TABLE_NAME, d;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER attendance_day_closed  BEFORE INSERT OR UPDATE OR DELETE ON attendance_day
  FOR EACH ROW EXECUTE FUNCTION guard_closed_month('work_date');
CREATE TRIGGER leave_day_closed       BEFORE INSERT OR UPDATE OR DELETE ON leave_day
  FOR EACH ROW EXECUTE FUNCTION guard_closed_month('leave_date');
CREATE TRIGGER employee_metric_closed BEFORE INSERT OR UPDATE OR DELETE ON employee_metric
  FOR EACH ROW EXECUTE FUNCTION guard_closed_month('period');
CREATE TRIGGER pay_entry_closed       BEFORE INSERT OR UPDATE OR DELETE ON pay_entry
  FOR EACH ROW EXECUTE FUNCTION guard_closed_month('period');

-- 12.6 Who may decide a request: never the requester; store managers' own
--      requests go to a head manager; employees decide nothing.
CREATE FUNCTION check_decider() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  emp_user  uuid;
  emp_role  user_role;
  dec_role  user_role;
  dec_store uuid;
BEGIN
  IF NEW.decided_by IS NULL THEN RETURN NEW; END IF;

  SELECT e.user_id, u.role INTO emp_user, emp_role
    FROM employee e JOIN user_account u ON u.id = e.user_id
   WHERE e.id = NEW.employee_id;

  SELECT role, store_id INTO dec_role, dec_store
    FROM user_account WHERE id = NEW.decided_by AND status = 'active';

  IF dec_role IS NULL THEN
    RAISE EXCEPTION 'decider not found or inactive';
  END IF;
  IF NEW.decided_by = emp_user THEN
    RAISE EXCEPTION 'nobody may decide their own request';
  END IF;
  IF emp_role = 'store_manager' AND dec_role <> 'head_manager' THEN
    RAISE EXCEPTION 'a store manager''s request must be decided by a head manager';
  END IF;
  IF dec_role = 'employee' THEN
    RAISE EXCEPTION 'employees cannot decide requests';
  END IF;
  IF dec_role = 'store_manager' AND dec_store <> NEW.store_id THEN
    RAISE EXCEPTION 'a store manager can only decide requests of their own store';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER leave_request_decider BEFORE INSERT OR UPDATE OF decided_by ON leave_request
  FOR EACH ROW EXECUTE FUNCTION check_decider();
CREATE TRIGGER attendance_correction_decider BEFORE INSERT OR UPDATE OF decided_by ON attendance_correction
  FOR EACH ROW EXECUTE FUNCTION check_decider();

-- ---------------------------------------------------------------------
-- 13. ROW-LEVEL SECURITY (second wall behind the application checks)
--     The API sets, per transaction:
--        SET LOCAL app.store_ids = '<uuid>,<uuid>,...'
--     (one store for a store manager or employee, all stores of the
--     organization for a head manager). If it is not set, no row is visible.
--     The API must connect as paynest_app, NOT as the table owner.
--     Auth tables (user_account, session, login_attempt), organization,
--     store and audit_log are scoped in the application layer.
-- ---------------------------------------------------------------------
CREATE FUNCTION app_store_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT string_to_array(NULLIF(current_setting('app.store_ids', true), ''), ',')::uuid[]
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'store_settings', 'employee', 'salary_structure', 'holiday',
    'attendance_day', 'attendance_correction',
    'leave_type', 'leave_request', 'leave_day', 'leave_ledger',
    'pay_rule', 'pay_entry', 'metric_definition', 'employee_metric',
    'payroll_run', 'payroll_item', 'payroll_line',
    'payslip', 'payslip_issue']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (store_id = ANY (app_store_ids())) '
      'WITH CHECK (store_id = ANY (app_store_ids()))', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 14. APPLICATION ROLE
--     Deployers set the login and password separately:
--        ALTER ROLE paynest_app LOGIN PASSWORD '...';
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'paynest_app') THEN
    CREATE ROLE paynest_app NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO paynest_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO paynest_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log, leave_ledger, login_attempt, payslip FROM paynest_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO paynest_app;

COMMIT;
