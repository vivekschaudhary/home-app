-- 0021_financial_accounts_institution_name.sql — WLT-27-2 fix
-- Add institution_name to financial_accounts for manual accounts.
-- The column exists on account_connections (for Plaid-sourced data) but was
-- omitted from financial_accounts when the manual-account route was built.
-- POST /api/accounts inserts institution_name; without this column the insert
-- fails with a column-not-found error (server_error 500).
-- Expand-only, nullable, no backfill needed (no existing manual rows).

alter table financial_accounts
  add column if not exists institution_name text;
