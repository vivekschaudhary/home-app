-- 0023_debts.sql — WLT-28-C: the debts table. A debt is user-declared configuration
-- (not a financial-audit record) → owner-CRUD RLS. Outstanding balance is always
-- DERIVED at read time via the amortization formula; it is never stored here.
-- source_flag_id → transaction_flags(id) ON DELETE SET NULL: the debt outlives the
-- detection artifact that spawned it (the user's acceptance is the authority).
-- 'recommendation' is nullable and never populated in WLT-28 — reserved for the
-- future recommendations bet (brief DRI Decision 3).
-- currency defaults to 'USD'; non-USD creation is gated at the API layer by
-- MULTI_CURRENCY_DEBT_ENABLED (blocked on WLT-27 Phase 2 substrate verification).

create table if not exists debts (
  id              uuid           primary key default gen_random_uuid(),
  user_id         uuid           not null references auth.users(id) on delete cascade,
  name            text           not null,
  principal       numeric(15,2)  not null check (principal > 0),
  annual_rate     numeric(8,6)   not null default 0 check (annual_rate >= 0),
  term_months     integer        not null check (term_months > 0),
  start_date      date           not null,
  currency        text           not null default 'USD',
  source_flag_id  uuid           references transaction_flags(id) on delete set null,
  recommendation  text,
  created_at      timestamptz    not null default now(),
  updated_at      timestamptz    not null default now()
);

create index if not exists idx_debts_user on debts (user_id);

-- Guard: set_updated_at() must exist (defined in 0001_init.sql). Raise an exception
-- rather than silently creating a broken trigger if migrations are out of order.
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'set_updated_at') then
    raise exception 'set_updated_at() function not found — ensure 0001_init.sql has been applied before this migration';
  end if;
end;
$$;

drop trigger if exists trg_debts_updated_at on debts;
create trigger trg_debts_updated_at before update on debts
  for each row execute function set_updated_at();

alter table debts enable row level security;

drop policy if exists debts_select_own on debts;
create policy debts_select_own on debts for select using (auth.uid() = user_id);

drop policy if exists debts_insert_own on debts;
create policy debts_insert_own on debts for insert with check (auth.uid() = user_id);

drop policy if exists debts_update_own on debts;
create policy debts_update_own on debts for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists debts_delete_own on debts;
create policy debts_delete_own on debts for delete using (auth.uid() = user_id);
