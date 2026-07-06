-- 0022_transaction_flags_debt.sql — WLT-28-A: extend the transaction_flags overlay
-- to admit the 'debt' flag type. The constraint name was verified as
-- transaction_flags_flag_type_check on ephemeral PG (WLT-25 discipline, confirmed
-- by 0017 which uses the same drop+re-add pattern). This is the third expansion:
-- subscription (0015) → +followup (0017) → +debt (this).
-- Additive-only: zero existing rows are invalidated (the check only ADMITs a new value).
-- OPS-2 auto-applies on deploy. No new column, no new index, no RLS change — all
-- existing policies + the partial active index cover 'debt' flags unchanged.

alter table transaction_flags drop constraint if exists transaction_flags_flag_type_check;
alter table transaction_flags add constraint transaction_flags_flag_type_check
  check (flag_type in ('subscription', 'followup', 'debt'));
