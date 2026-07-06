-- 0024_accept_debt_candidate_rpc.sql — WLT-28-4: SECURITY DEFINER RPC to atomically
-- accept a debt candidate: validates the transaction_flags row belongs to the user and
-- is an active auto-debt candidate, inserts the debts row, and flips the flag
-- source='user' — all in a single Postgres transaction. Raised exception rolls back both
-- writes, so the debt row is never created without the flag being updated, and vice versa.
--
-- Parameters:
--   p_user_id    uuid    — the authenticated user (validated against the flag's user_id)
--   p_flag_id    uuid    — the transaction_flags.id of the debt candidate being accepted
--   p_debt_payload jsonb — the debt fields: name, principal, annualRate, termMonths,
--                          startDate, currency. Keys use camelCase to match the API body.
--
-- Returns: uuid — the newly created debts.id.
-- Raises:  'INVALID_SOURCE_FLAG' (SQLSTATE P0001) if the flag doesn't exist, doesn't
--          belong to the user, or is not an active auto-debt candidate.
--
-- SECURITY DEFINER note: runs as the function owner (bypasses RLS) so it can write to
-- both transaction_flags and debts in one transaction. User ownership is validated
-- explicitly via p_user_id. set search_path = public locks the schema to prevent
-- search-path injection attacks.

create or replace function accept_debt_candidate(
  p_user_id     uuid,
  p_flag_id     uuid,
  p_debt_payload jsonb
) returns uuid
  language plpgsql
  security definer
  set search_path = public
as $$
declare
  v_debt_id uuid;
begin
  -- 1. Validate the flag: must exist, belong to this user, and be an active auto-debt candidate.
  if not exists (
    select 1 from transaction_flags
    where id           = p_flag_id
      and user_id      = p_user_id
      and flag_type    = 'debt'
      and source       = 'auto'
      and dismissed_at is null
  ) then
    raise exception 'INVALID_SOURCE_FLAG' using errcode = 'P0001';
  end if;

  -- 2. Insert the debts row from the payload.
  insert into debts (
    user_id,
    name,
    principal,
    annual_rate,
    term_months,
    start_date,
    currency,
    source_flag_id
  )
  values (
    p_user_id,
    p_debt_payload->>'name',
    (p_debt_payload->>'principal')::numeric,
    coalesce((p_debt_payload->>'annualRate')::numeric, 0),
    (p_debt_payload->>'termMonths')::integer,
    (p_debt_payload->>'startDate')::date,
    coalesce(p_debt_payload->>'currency', 'USD'),
    p_flag_id
  )
  returning id into v_debt_id;

  -- 3. Flip the flag to source='user' — clears the auto-candidate state so the badge
  --    no longer appears on this transaction in the ledger.
  update transaction_flags
  set source = 'user'
  where id        = p_flag_id
    and user_id   = p_user_id
    and flag_type = 'debt';

  return v_debt_id;
end;
$$;
