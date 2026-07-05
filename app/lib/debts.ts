// WLT-28-B/C — Debt reads + writes under the user's RLS session. Mirrors
// app/lib/subscriptions.ts (mark/resolve + funnel emit once). The debt overlay is
// orthogonal to the category and subscription axes — never touches the category
// resolver or any budget/spend helper (guarded by debt-orthogonality.guard.test.ts).

import { createServerSupabase } from "@vc1023/passkey-2fa";
import { FUNNEL_EVENTS, calculateOutstandingBalance, type DebtDTO } from "@wealth/core";
import {
  acceptDebtCandidate,
  type CreateDebtPayload,
  createDebt,
  deleteDebt,
  dismissDebtCandidate,
  readDebtCandidateKeys as _readDebtCandidateKeys,
  readDebts as readDebtsRows,
  type UpdateDebtPayload,
  updateDebt,
} from "@wealth/db/debts";
import { emitFunnel } from "@wealth/db/emit";

export type { DebtDTO };
export type DebtWriteResult = { ok: true } | { ok: false; error: "invalid" | "save_failed" };
export type DebtCreateResult = { ok: true; debt: DebtDTO } | { ok: false; error: "invalid" | "save_failed" | "flag_not_found" };
export type DebtUpdateResult = { ok: true; debt: DebtDTO } | { ok: false; error: "invalid" | "save_failed" };

type DebtRow = Awaited<ReturnType<typeof readDebtsRows>>[number];

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function toDTO(row: DebtRow, asOf: string): DebtDTO {
  const principal = Number(row.principal);
  const annualRate = Number(row.annual_rate);
  return {
    id: row.id,
    name: row.name,
    principal,
    annualRate,
    termMonths: row.term_months,
    startDate: row.start_date,
    currency: row.currency,
    outstandingBalance: calculateOutstandingBalance({
      principal,
      annualRate,
      termMonths: row.term_months,
      startDate: row.start_date,
      asOf,
    }),
    sourceFlagId: row.source_flag_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The user's confirmed debts with calculated outstanding balances (newest first). */
export async function readDebtsView(userId: string): Promise<DebtDTO[]> {
  const supabase = await createServerSupabase();
  const rows = await readDebtsRows(supabase, userId);
  const asOf = todayUtc();
  return rows.map((r) => toDTO(r, asOf));
}

/** Dismiss a debt candidate — suppresses the badge; the detector won't re-surface it.
 * Sets dismissed_at on the transaction_flags row. */
export async function dismissDebtCandidateForUser(userId: string, dedupKey: string): Promise<DebtWriteResult> {
  if (!dedupKey || typeof dedupKey !== "string") return { ok: false, error: "invalid" };
  const supabase = await createServerSupabase();
  try {
    await dismissDebtCandidate(supabase, userId, dedupKey);
  } catch {
    return { ok: false, error: "save_failed" };
  }
  await emitFunnel(FUNNEL_EVENTS.DEBT_CANDIDATE_DISMISSED, userId, {});
  return { ok: true };
}

/** Create a debt — manual or from a detected candidate. If `sourceFlagId` is set:
 * validates ownership of the active auto-candidate flag, creates the debt row, then
 * accepts the flag (flip source='user') to clear the badge. Uses a compensating
 * DELETE if the flag-accept step fails (sequential write + rollback). */
export async function createDebtForUser(userId: string, payload: CreateDebtPayload): Promise<DebtCreateResult> {
  if (!payload.name?.trim() || payload.principal <= 0 || payload.termMonths <= 0) {
    return { ok: false, error: "invalid" };
  }
  const supabase = await createServerSupabase();

  // Validate the source flag if provided.
  let candidateDedupKey: string | null = null;
  if (payload.sourceFlagId) {
    const { data: flagRow } = await supabase
      .from("transaction_flags")
      .select("id, dedup_key")
      .eq("id", payload.sourceFlagId)
      .eq("user_id", userId)
      .eq("flag_type", "debt")
      .eq("source", "auto")
      .is("dismissed_at", null)
      .maybeSingle();
    if (!flagRow) return { ok: false, error: "flag_not_found" };
    candidateDedupKey = (flagRow as { id: string; dedup_key: string }).dedup_key;
  }

  let debtId: string;
  try {
    const created = await createDebt(supabase, userId, payload);
    debtId = created.id;
  } catch {
    return { ok: false, error: "save_failed" };
  }

  // Accept the flag: flip source='user' to clear the transaction-feed badge.
  // If this fails, compensate by deleting the debt to keep state consistent.
  if (candidateDedupKey) {
    try {
      await acceptDebtCandidate(supabase, userId, candidateDedupKey);
    } catch {
      await supabase.from("debts").delete().eq("id", debtId).eq("user_id", userId);
      return { ok: false, error: "save_failed" };
    }
  }

  await emitFunnel(FUNNEL_EVENTS.DEBT_CREATED, userId, {
    fromCandidate: !!payload.sourceFlagId,
    currency: payload.currency,
  });

  // Read back the created debt to return the DTO with calculated balance.
  const rows = await readDebtsRows(supabase, userId);
  const created = rows.find((r) => r.id === debtId);
  if (!created) return { ok: false, error: "save_failed" };
  return { ok: true, debt: toDTO(created, todayUtc()) };
}

/** Update a debt (name, principal, rate, term, startDate corrections). */
export async function updateDebtForUser(userId: string, id: string, patch: UpdateDebtPayload): Promise<DebtUpdateResult> {
  if (!id) return { ok: false, error: "invalid" };
  const supabase = await createServerSupabase();
  try {
    await updateDebt(supabase, userId, id, patch);
  } catch {
    return { ok: false, error: "save_failed" };
  }
  const rows = await readDebtsRows(supabase, userId);
  const updated = rows.find((r) => r.id === id);
  if (!updated) return { ok: false, error: "save_failed" };
  return { ok: true, debt: toDTO(updated, todayUtc()) };
}

/** Delete a debt. Does NOT re-surface the originating candidate flag (flag stays
 * source='user' so the badge won't reappear). */
export async function deleteDebtForUser(userId: string, id: string): Promise<DebtWriteResult> {
  if (!id) return { ok: false, error: "invalid" };
  const supabase = await createServerSupabase();
  try {
    await deleteDebt(supabase, userId, id);
  } catch {
    return { ok: false, error: "save_failed" };
  }
  return { ok: true };
}

/** Re-export for the transaction-list read (per-row `isDebtCandidate` indicator). */
export { _readDebtCandidateKeys as readDebtCandidateKeys };
