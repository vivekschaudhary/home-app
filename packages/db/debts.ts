// WLT-28-B/C — Debt candidate reads + debt CRUD. Debt candidates are transaction_flags
// rows with flag_type='debt', source='auto', dismissed_at IS NULL. Debts are rows in
// the new `debts` table (owner-CRUD RLS). Orthogonal to the category and subscription
// axes — never touches the category resolver or any budget/spend helper
// (guarded by app/lib/debt-orthogonality.guard.test.ts).

import { createServiceSupabase } from "@vc1023/passkey-2fa";
import { readAllPaged } from "./paged";

type SupabaseClientT = ReturnType<typeof createServiceSupabase>;

/** The set of `dedup_key`s that have an active (non-dismissed) auto-detected debt
 * candidate flag. Used by the transaction-list per-row `isDebtCandidate` indicator.
 * Mirrors `readSubscriptionFlags` — paginated past the 1000-row cap. */
export async function readDebtCandidateKeys(client: SupabaseClientT, userId: string): Promise<Set<string>> {
  const rows = await readAllPaged<{ dedup_key: string }>(
    (from, to) =>
      client
        .from("transaction_flags")
        .select("dedup_key")
        .eq("user_id", userId)
        .eq("flag_type", "debt")
        .eq("source", "auto")
        .is("dismissed_at", null)
        .order("dedup_key", { ascending: true })
        .range(from, to),
    "debt-candidate-keys",
  );
  return new Set(rows.map((r) => r.dedup_key));
}

/** Dismiss a debt candidate — sets dismissed_at so the detector never re-surfaces it.
 * Uses the owner UPDATE policy (authenticated RLS client). */
export async function dismissDebtCandidate(client: SupabaseClientT, userId: string, dedupKey: string): Promise<void> {
  const { error } = await client
    .from("transaction_flags")
    .update({ dismissed_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("dedup_key", dedupKey)
    .eq("flag_type", "debt")
    .is("dismissed_at", null);
  if (error) throw new Error(`[debts] dismiss candidate failed for ${userId}: ${error.message}`);
}

/** Accept a debt candidate — flip source='user' and clear dismissed_at. Called after
 * creating the debts row to clear the badge (the sequential-write accept flow). */
export async function acceptDebtCandidate(client: SupabaseClientT, userId: string, dedupKey: string): Promise<void> {
  const { error } = await client
    .from("transaction_flags")
    .update({ source: "user", dismissed_at: null })
    .eq("user_id", userId)
    .eq("dedup_key", dedupKey)
    .eq("flag_type", "debt");
  if (error) throw new Error(`[debts] accept candidate failed for ${userId}: ${error.message}`);
}

export interface CreateDebtPayload {
  name: string;
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
  currency: string;
  sourceFlagId: string | null;
}

/** Create a new debt row (owner-scoped; RLS enforces user_id = auth.uid()). Returns
 * the newly-created row's id. */
export async function createDebt(client: SupabaseClientT, userId: string, payload: CreateDebtPayload): Promise<{ id: string }> {
  const { data, error } = await client
    .from("debts")
    .insert({
      user_id: userId,
      name: payload.name,
      principal: payload.principal,
      annual_rate: payload.annualRate,
      term_months: payload.termMonths,
      start_date: payload.startDate,
      currency: payload.currency,
      source_flag_id: payload.sourceFlagId,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`[debts] create failed for ${userId}: ${error?.message ?? "no data"}`);
  return data as { id: string };
}

export interface DebtRow {
  id: string;
  name: string;
  principal: number | string;
  annual_rate: number | string;
  term_months: number;
  start_date: string;
  currency: string;
  source_flag_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Read all debts for a user (owner-scoped). Expected to be small per user (<50 rows);
 * paginated defensively per the readAllPaged guardrail. */
export async function readDebts(client: SupabaseClientT, userId: string): Promise<DebtRow[]> {
  return readAllPaged<DebtRow>(
    (from, to) =>
      client
        .from("debts")
        .select("id, name, principal, annual_rate, term_months, start_date, currency, source_flag_id, created_at, updated_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .range(from, to),
    "debts-read",
  );
}

export interface UpdateDebtPayload {
  name?: string;
  principal?: number;
  annualRate?: number;
  termMonths?: number;
  startDate?: string;
}

/** Update a debt row (owner-scoped; RLS enforces ownership at DB level). */
export async function updateDebt(client: SupabaseClientT, userId: string, id: string, patch: UpdateDebtPayload): Promise<void> {
  const update: Record<string, unknown> = {};
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.principal !== undefined) update.principal = patch.principal;
  if (patch.annualRate !== undefined) update.annual_rate = patch.annualRate;
  if (patch.termMonths !== undefined) update.term_months = patch.termMonths;
  if (patch.startDate !== undefined) update.start_date = patch.startDate;
  if (Object.keys(update).length === 0) return;
  const { error } = await client
    .from("debts")
    .update(update)
    .eq("user_id", userId)
    .eq("id", id);
  if (error) throw new Error(`[debts] update failed for ${userId}/${id}: ${error.message}`);
}

/** Delete a debt row (owner-scoped). Does NOT re-surface the originating candidate
 * flag — the flag's source='user' stays, so the badge won't reappear. */
export async function deleteDebt(client: SupabaseClientT, userId: string, id: string): Promise<void> {
  const { error } = await client
    .from("debts")
    .delete()
    .eq("user_id", userId)
    .eq("id", id);
  if (error) throw new Error(`[debts] delete failed for ${userId}/${id}: ${error.message}`);
}
