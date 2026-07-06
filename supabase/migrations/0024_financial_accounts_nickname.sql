-- 0024_financial_accounts_nickname.sql
-- Add optional nickname and holder_name columns to financial_accounts.
-- Applies to both Plaid and manual accounts; OPS-2 auto-applies on deploy.
alter table financial_accounts
  add column if not exists nickname    text,
  add column if not exists holder_name text;
