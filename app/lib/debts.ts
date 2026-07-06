// WLT-28-4 — Debt reads + writes under the user's RLS session. The outstanding
// balance is computed server-side via the pure amortization formula from @wealth/core
// (never stored). This file is server-only — "use client" components call
// fetch('/api/debts') (client-server boundary rule). Orthogonal to category and
// subscription axes (guarded by debts.guard.test.ts).

import { createServerSupabase } from "@vc1023/passkey-2fa";
import { FUNNEL_EVENTS, calculateOutstandingBalance, type DebtSummary } from "@wealth/core";
import {
  createDebt,
  dismissDebtCandidate,
  readDebtById,
  readDebts,
  updateDebt,
  deleteDebt,
  type CreateDebtPayload,
  type DbDebt,
  type UpdateDebtPatch,
} from "@wealth/db/debts";
import { emitFunnel } from "@wealth/db/emit";

function toDebtSummary(row: DbDebt, asOf: string): DebtSummary {
  return {
    id: row.id,
    name: row.name,
    principal: Number(row.principal),
    annualRate: Number(row.annual_rate),
    termMonths: row.term_months,
    startDate: row.start_date,
    currency: row.currency,
    outstandingBalance: calculateOutstandingBalance({
      principal: Number(row.principal),
      annualRate: Number(row.annual_rate),
      termMonths: row.term_months,
      startDate: row.start_date,
      asOf,
    }),
    sourceFlagId: row.source_flag_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** List all debts for a user with calculated outstanding balance. Emits
 * DEBT_TRACKER_VIEWED (adoption signal — a visit to the Debt Tracker page). */
export async function readDebtsForUser(userId: string): Promise<DebtSummary[]> {
  const supabase = await createServerSupabase();
  const rows = await readDebts(supabase, userId);
  const asOf = new Date().toISOString().slice(0, 10);
  const summaries = rows.map((row) => toDebtSummary(row, asOf));
  await emitFunnel(FUNNEL_EVENTS.DEBT_TRACKER_VIEWED, userId, {});
  return summaries;
}

/** Dismiss a debt candidate (sets dismissed_at on the flag). The badge no longer
 * appears and the detection job skips it on subsequent runs. Emits DEBT_CANDIDATE_DISMISSED. */
export async function dismissDebtCandidateForUser(userId: string, dedupKey: string): Promise<void> {
  const supabase = await createServerSupabase();
  await dismissDebtCandidate(supabase, userId, dedupKey);
  await emitFunnel(FUNNEL_EVENTS.DEBT_CANDIDATE_DISMISSED, userId, {});
}

export type DebtWriteResult =
  | { ok: true; debt: DebtSummary }
  | { ok: false; error: "INVALID_SOURCE_FLAG" | "save_failed" };

/** Create a debt — either from a candidate (sourceFlagId present) or manually.
 * When sourceFlagId is provided, uses the accept_debt_candidate SECURITY DEFINER RPC
 * (migration 0024) so the INSERT + flag UPDATE are atomic. On RPC validation failure
 * (flag doesn't exist or doesn't belong to the user) returns INVALID_SOURCE_FLAG.
 * Emits DEBT_CREATED on success. */
export async function createDebtForUser(
  userId: string,
  payload: CreateDebtPayload,
): Promise<DebtWriteResult> {
  const supabase = await createServerSupabase();
  const asOf = new Date().toISOString().slice(0, 10);

  let row: DbDebt;

  if (payload.sourceFlagId) {
    // Atomic accept flow: validate flag + insert debt + update flag in one transaction.
    const { data: debtId, error: rpcErr } = await (supabase as Awaited<ReturnType<typeof createServerSupabase>>).rpc(
      "accept_debt_candidate",
      {
        p_user_id: userId,
        p_flag_id: payload.sourceFlagId,
        p_debt_payload: {
          name: payload.name,
          principal: payload.principal,
          annualRate: payload.annualRate,
          termMonths: payload.termMonths,
          startDate: payload.startDate,
          currency: payload.currency,
        },
      },
    );
    if (rpcErr) {
      // The RPC raises 'INVALID_SOURCE_FLAG' (SQLSTATE P0001) for validation failures.
      if (rpcErr.code === "P0001" || (typeof rpcErr.message === "string" && rpcErr.message.includes("INVALID_SOURCE_FLAG"))) {
        return { ok: false, error: "INVALID_SOURCE_FLAG" };
      }
      return { ok: false, error: "save_failed" };
    }
    const fetched = await readDebtById(supabase, userId, debtId as string);
    if (!fetched) return { ok: false, error: "save_failed" };
    row = fetched;
  } else {
    // Manual creation — no flag involved.
    try {
      row = await createDebt(supabase, userId, payload);
    } catch {
      return { ok: false, error: "save_failed" };
    }
  }

  await emitFunnel(FUNNEL_EVENTS.DEBT_CREATED, userId, { manual: !payload.sourceFlagId });
  return { ok: true, debt: toDebtSummary(row, asOf) };
}

export type DebtUpdateResult =
  | { ok: true; debt: DebtSummary }
  | { ok: false; error: "not_found" | "save_failed" };

/** Patch a debt (name, principal, annual_rate, term_months, start_date corrections).
 * Returns not_found if the debt doesn't exist or belongs to another user. */
export async function updateDebtForUser(
  userId: string,
  id: string,
  patch: UpdateDebtPatch,
): Promise<DebtUpdateResult> {
  const supabase = await createServerSupabase();
  let row: DbDebt | null;
  try {
    row = await updateDebt(supabase, userId, id, patch);
  } catch {
    return { ok: false, error: "save_failed" };
  }
  if (!row) return { ok: false, error: "not_found" };
  const asOf = new Date().toISOString().slice(0, 10);
  return { ok: true, debt: toDebtSummary(row, asOf) };
}

/** Delete a debt. No-op if the debt doesn't exist (idempotent). Does NOT re-surface
 * the originating candidate — the flag stays source='user'. */
export async function deleteDebtForUser(userId: string, id: string): Promise<void> {
  const supabase = await createServerSupabase();
  await deleteDebt(supabase, userId, id);
}
