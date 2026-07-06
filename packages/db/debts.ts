import { createServiceSupabase } from "@vc1023/passkey-2fa";
import { readAllPaged } from "./paged";

// WLT-28-4 — DB layer for debt candidates (transaction_flags, flag_type='debt') and
// the debts table. Owner-scoped reads/writes; never touches the category or
// subscription axes (orthogonality invariant guarded by debts.guard.test.ts).
// acceptDebtCandidate is provided for completeness but the primary accept path is the
// SECURITY DEFINER RPC (migration 0024) — use that for the atomic accept flow.

type SupabaseClientT = ReturnType<typeof createServiceSupabase>;

export interface DbDebt {
  id: string;
  user_id: string;
  name: string;
  principal: number | string;
  annual_rate: number | string;
  term_months: number;
  start_date: string;
  currency: string;
  source_flag_id: string | null;
  recommendation: string | null;
  created_at: string;
  updated_at: string;
}

/** The set of dedup_keys for the user's active (not dismissed) auto-detected debt
 * candidates. Uses the idx_transaction_flags_active partial index by filtering
 * dismissed_at IS NULL (the WLT-21 lesson: filter lives in the query, not RLS). */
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

/** Dismiss a debt candidate — sets dismissed_at = now() so the badge no longer
 * appears and the detection job skips it (ON CONFLICT DO NOTHING). */
export async function dismissDebtCandidate(client: SupabaseClientT, userId: string, dedupKey: string): Promise<void> {
  const { error } = await client
    .from("transaction_flags")
    .update({ dismissed_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("dedup_key", dedupKey)
    .eq("flag_type", "debt")
    .is("dismissed_at", null);
  if (error) throw new Error(`[debts] dismiss failed for ${userId}/${dedupKey}: ${error.message}`);
}

/** Flip a debt flag to source='user' — clears the auto-candidate state. Called by
 * the accept_debt_candidate RPC (migration 0024) atomically; exported here for
 * direct use in the dismiss-and-recreate edge case. */
export async function acceptDebtCandidate(client: SupabaseClientT, userId: string, dedupKey: string): Promise<void> {
  const { error } = await client
    .from("transaction_flags")
    .update({ source: "user" })
    .eq("user_id", userId)
    .eq("dedup_key", dedupKey)
    .eq("flag_type", "debt");
  if (error) throw new Error(`[debts] accept failed for ${userId}/${dedupKey}: ${error.message}`);
}

export type CreateDebtPayload = {
  name: string;
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
  currency: string;
  sourceFlagId?: string | null;
};

/** Insert a debts row via the authenticated client (owner RLS applies). Returns the
 * inserted row. Use for manual debt creation (no sourceFlagId). For the atomic
 * from-candidate flow, use the accept_debt_candidate RPC instead. */
export async function createDebt(client: SupabaseClientT, userId: string, payload: CreateDebtPayload): Promise<DbDebt> {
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
      source_flag_id: payload.sourceFlagId ?? null,
    })
    .select()
    .single();
  if (error) throw new Error(`[debts] create failed for ${userId}: ${error.message}`);
  return data as DbDebt;
}

/** Read all debts for a user, ordered by created_at DESC. Paginated past the
 * 1000-row cap (readAllPaged convention). Uses idx_debts_user. */
export async function readDebts(client: SupabaseClientT, userId: string): Promise<DbDebt[]> {
  return readAllPaged<DbDebt>(
    (from, to) =>
      client
        .from("debts")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .range(from, to),
    "debts",
  );
}

/** Read a single debt by id, scoped to the user. Returns null if not found. */
export async function readDebtById(client: SupabaseClientT, userId: string, id: string): Promise<DbDebt | null> {
  const { data, error } = await client
    .from("debts")
    .select("*")
    .eq("user_id", userId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`[debts] read failed for ${userId}/${id}: ${error.message}`);
  return data as DbDebt | null;
}

export type UpdateDebtPatch = Partial<{
  name: string;
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
}>;

/** PATCH a debt row. Owner RLS scopes the write to the authenticated user. Returns
 * null if the debt doesn't exist or belongs to another user. */
export async function updateDebt(client: SupabaseClientT, userId: string, id: string, patch: UpdateDebtPatch): Promise<DbDebt | null> {
  const update: Record<string, unknown> = {};
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.principal !== undefined) update.principal = patch.principal;
  if (patch.annualRate !== undefined) update.annual_rate = patch.annualRate;
  if (patch.termMonths !== undefined) update.term_months = patch.termMonths;
  if (patch.startDate !== undefined) update.start_date = patch.startDate;

  const { data, error } = await client
    .from("debts")
    .update(update)
    .eq("user_id", userId)
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) throw new Error(`[debts] update failed for ${userId}/${id}: ${error.message}`);
  return data as DbDebt | null;
}

/** Delete a debt row. Owner RLS scopes the delete; no-op if not found (idempotent).
 * Does NOT modify the originating transaction_flags row — the badge stays cleared
 * (source='user') after debt deletion, preventing re-surface. */
export async function deleteDebt(client: SupabaseClientT, userId: string, id: string): Promise<void> {
  const { error } = await client
    .from("debts")
    .delete()
    .eq("user_id", userId)
    .eq("id", id);
  if (error) throw new Error(`[debts] delete failed for ${userId}/${id}: ${error.message}`);
}
