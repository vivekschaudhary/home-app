// WLT-21-1 — the Budget & Spending reads + writes, wired to Supabase. The
// COMPUTATIONS are pure in @wealth/core (budget.ts); this file reads the rows
// (owner-scoped, under the user's RLS session) and assembles the view. The
// /budget RSC calls getBudgetView on every load → reconcile-on-load, never stale
// props (the #36 / [real-path-integration-coverage] lesson). Persistence (save /
// clear) happens in the route-handler path, never in RSC render.

import { createServerSupabase } from "@vc1023/passkey-2fa";
import {
  type BudgetRow,
  type SavedBudget,
  type SpendingTxn,
  buildBudgetRows,
  computeMonthlySeries,
  computeTypicalMonthlyTotal,
  canonicalDisplayName,
  effectiveCategory,
  isEssentialCategory,
  seriesMonthKeys,
} from "@wealth/core";
import { readCanonicalCategoryNames, readCategoryAssignments, readCategorySpendingFlags } from "@wealth/db/categories";
import { readAllPaged } from "@wealth/db/paged";
import { readCategoryKinds } from "./categories";

// ~13 months: 12 full calendar months for the year-spread (WLT-21-2) — also
// comfortably covers the recommendation's trailing-6-month window + this month.
const TRAILING_DAYS = 400;
const SERIES_MONTHS = 12;

type Supa = Awaited<ReturnType<typeof createServerSupabase>>;

export interface BudgetView {
  rows: BudgetRow[];
  asOfMonth: string; // 'YYYY-MM'
  typicalMonthlyTotal: number | null; // the percent helper base ("≈ $X/mo")
  hasData: boolean; // any transactions at all (else the connect-an-account empty state)
  /** WLT-21-2: per-category 12-month spend series (index 0 = oldest … 11 = current "so far"). */
  series: Record<string, number[]>;
  seriesMonths: string[]; // the 12 ordered 'YYYY-MM' keys (oldest → current)
  /** WLT-22-5: count of THIS-month debit transactions set aside as non-spending
   * (transfers/payments) — drives the review nudge; 0 ⇒ no nudge, no group. */
  setAsideCount: number;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The first day of the month AFTER `month` ('YYYY-MM') — the exclusive upper bound. */
function nextMonthStart(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-01`;
}

/**
 * The user's trailing ~7 months of transactions — owner-SELECT under the user's
 * RLS session (the policy already hides superseded/removed rows). Amounts /
 * category / direction / date only — no merchant or description (no PII).
 *
 * `activeCurrency` scopes the read to a single currency so multi-currency users
 * never see cross-currency totals. Default 'USD' (always the right value until
 * MULTI_CURRENCY_ACCOUNTS_ENABLED is on in WLT-27-5).
 */
async function readSpendingForBudgets(userId: string, supabase: Supa, activeCurrency = "USD"): Promise<SpendingTxn[]> {
  const since = new Date(Date.now() - TRAILING_DAYS * 86_400_000).toISOString().slice(0, 10);
  // WLT-22-2: resolve each txn's category through the ONE shared helper
  // (saved ?? Plaid) so the budget groups by the user's category, not Plaid's raw
  // one — consistent with recap + anomaly (the brief's #1 guardrail).
  // FIX-2026-06-20b: page past PostgREST's 1000-row cap. ~400 days for a
  // high-volume account is well over 1000 transactions; a single uncapped read
  // returned only the first 1000, so every budget total (this month + the 12-month
  // year-spread) silently undercounted. Ordered by dedup_key (stable, unique per
  // user) so the windows tile cleanly.
  const [rows, assignments, canonicalNames] = await Promise.all([
    readAllPaged<{
      dedup_key: string;
      direction: string;
      category: string | null;
      amount: number | string;
      occurred_on: string;
      currency: string;
    }>(
      (from, to) =>
        supabase
          .from("transactions")
          .select("dedup_key, direction, category, amount, occurred_on, currency")
          .eq("user_id", userId)
          .eq("currency", activeCurrency)
          .gte("occurred_on", since)
          .order("dedup_key", { ascending: true })
          .range(from, to),
      "budget-spending",
    ),
    readCategoryAssignments(supabase, userId),
    readCanonicalCategoryNames(supabase, userId), // FIX-2026-09-01 — fold duplicate spellings
  ]);
  return rows.map((r) => {
    const row = r as {
      dedup_key: string;
      direction: string;
      category: string | null;
      amount: number | string;
      occurred_on: string;
      currency: string;
    };
    return {
      direction: row.direction,
      category: canonicalDisplayName(effectiveCategory(row.category, assignments.get(row.dedup_key)), canonicalNames),
      amount: Number(row.amount),
      occurredOn: row.occurred_on,
      currency: row.currency,
    };
  });
}

/** The user's budgets — owner-SELECT. */
async function readBudgets(userId: string, supabase: Supa): Promise<SavedBudget[]> {
  const { data } = await supabase
    .from("budgets")
    .select("category, limit_amount, limit_percent")
    .eq("user_id", userId);
  return (data ?? []).map((r) => {
    const row = r as { category: string; limit_amount: number | string | null; limit_percent: number | string | null };
    return {
      category: row.category,
      limitAmount: row.limit_amount == null ? null : Number(row.limit_amount),
      limitPercent: row.limit_percent == null ? null : Number(row.limit_percent),
    };
  });
}

/** Assemble the budget table view (read-only; the page emits budget_viewed).
 *
 * `activeCurrency` scopes spending to a single currency. Default 'USD' (until
 * MULTI_CURRENCY_ACCOUNTS_ENABLED is on and WLT-27-5 wires the region switcher).
 */
export async function getBudgetView(userId: string, activeCurrency = "USD"): Promise<BudgetView> {
  const supabase = await createServerSupabase();
  const [txns, budgets, kinds, flags] = await Promise.all([
    readSpendingForBudgets(userId, supabase, activeCurrency),
    readBudgets(userId, supabase),
    readCategoryKinds(userId, supabase),
    readCategorySpendingFlags(supabase, userId),
  ]);
  const asOf = todayUtc();
  const seriesMap = computeMonthlySeries(txns, asOf, SERIES_MONTHS);
  const series: Record<string, number[]> = {};
  for (const [cat, arr] of seriesMap) series[cat] = arr;
  // WLT-22-2: classify by the user's own category kind (a custom "Rent" they
  // marked essential), falling back to the built-in allow-list for anything
  // they haven't classified (incl. an unseeded user → identical to today).
  const isEssential = (name: string) => (kinds.has(name) ? kinds.get(name) === "essential" : isEssentialCategory(name));
  // WLT-22-5: a category counts as spending unless the user's own row says
  // otherwise (the protected "Transfers & Payments" + any category they flag).
  // Default true for unknown names → an unseeded user is identical to today.
  const countsAsSpending = (name: string) => flags.get(name) ?? true;
  const month = asOf.slice(0, 7);
  const setAsideCount = txns.filter(
    (t) => t.direction === "debit" && t.occurredOn.slice(0, 7) === month && !countsAsSpending(t.category ?? ""),
  ).length;
  return {
    rows: buildBudgetRows({ budgets, txns, asOf, isEssential, countsAsSpending }),
    asOfMonth: month,
    typicalMonthlyTotal: computeTypicalMonthlyTotal(txns, asOf, countsAsSpending),
    hasData: txns.length > 0,
    series,
    seriesMonths: seriesMonthKeys(asOf, SERIES_MONTHS),
    setAsideCount,
  };
}

export type BudgetSaveResult = { ok: true } | { ok: false; error: "invalid" | "save_failed" };

/**
 * Set or update the user's budget for one category — owner-scoped (RLS). Exactly
 * one of amount/percent. Upsert on the `(user_id, category)` unique constraint
 * (insert, or update the existing cap — switching $↔% clears the other column).
 */
export async function saveBudgetForUser(input: {
  userId: string;
  category: string;
  limitAmount: number | null;
  limitPercent: number | null;
}): Promise<BudgetSaveResult> {
  const { userId, category } = input;
  if (!category || typeof category !== "string") return { ok: false, error: "invalid" };
  const hasAmount = input.limitAmount != null;
  const hasPercent = input.limitPercent != null;
  if (hasAmount === hasPercent) return { ok: false, error: "invalid" }; // exactly one
  const limitAmount = hasAmount ? Math.round((input.limitAmount as number) * 100) / 100 : null;
  const limitPercent = hasPercent ? Math.round((input.limitPercent as number) * 100) / 100 : null;
  if (limitAmount != null && !(limitAmount > 0)) return { ok: false, error: "invalid" };
  if (limitPercent != null && !(limitPercent > 0 && limitPercent <= 100)) return { ok: false, error: "invalid" };

  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from("budgets")
    .upsert(
      { user_id: userId, category, limit_amount: limitAmount, limit_percent: limitPercent },
      { onConflict: "user_id,category" },
    );
  if (error) return { ok: false, error: "save_failed" };
  return { ok: true };
}

/**
 * Clear the user's budget for a category — HARD delete (budgets_delete_own). Soft-
 * delete via the authenticated path is structurally impossible here (see 0010),
 * and a budget cap needs no audit trail.
 */
export async function clearBudgetForUser(input: { userId: string; category: string }): Promise<BudgetSaveResult> {
  if (!input.category) return { ok: false, error: "invalid" };
  const supabase = await createServerSupabase();
  const { error } = await supabase
    .from("budgets")
    .delete()
    .eq("user_id", input.userId)
    .eq("category", input.category);
  if (error) return { ok: false, error: "save_failed" };
  return { ok: true };
}

// WLT-22-1 — the line items behind a category's "this month so far" number.
// WLT-22-2 adds `dedupKey` (the recategorize write target) + `category` (the
// item's RESOLVED current category name, for the picker's "current" mark).
export interface CategoryTransaction {
  dedupKey: string;
  occurredOn: string;
  merchant: string | null;
  description: string;
  amount: number;
  category: string; // resolved current category ("" = the null-category "Other" bucket)
}
export type CategoryTransactionsResult =
  | { ok: true; items: CategoryTransaction[]; total: number }
  | { ok: false }; // a DB/RLS error — the caller must surface the error state, never a blank panel

/**
 * The transactions that make up a category's current-month total — owner-SELECT
 * under the user's RLS session. Uses the SAME filter as computeMonthlySpending
 * (debits in this month, up to today) so the listed Total reconciles to the
 * budget row EXACTLY (the honesty contract). `category === ""` → the null-category
 * "Other" bucket. Newest first. The user's own merchant/description — no PII fabricated.
 * WLT-27-5: `currency` scopes to one region (same default as getBudgetView) so the
 * drill total reconciles to the budget row when a non-USD region is active.
 */
export async function readCategoryTransactions(
  userId: string,
  category: string,
  month: string, // 'YYYY-MM'
  currency = "USD",
): Promise<CategoryTransactionsResult> {
  const supabase = await createServerSupabase();
  const asOf = todayUtc();
  // Bound to exactly THIS month: [month-01, next-month-01). The `<= today` keeps
  // the current month "so far" (matches computeMonthlySpending) and is a no-op for
  // a past month (whose end is already ≤ today) — so a non-current month never
  // bleeds into later months (the API contract holds for any caller).
  //
  // WLT-22-2: we can't filter on `transactions.category` in SQL anymore — the
  // category the user sees is the RESOLVED one (saved ?? Plaid). Fetch the month's
  // debits + the assignment map, resolve each, then filter to the target category
  // — so a transaction MOVED into this category appears and one moved OUT drops
  // (the AC4 reconcile: drill total stays equal to the budget row).
  // FIX-2026-06-20b: page past PostgREST's 1000-row cap so a heavy single month
  // still reconciles EXACTLY to the (now also paged) budget row — drilling a
  // >1000-debit month would otherwise list a truncated, smaller-than-the-row total.
  // occurred_on alone isn't a total order (ties), so add dedup_key as the stable
  // tiebreaker for clean window tiling. readAllPaged THROWS on a db error, so the
  // try/catch preserves AC3 (a failure must NOT masquerade as "no transactions").
  let data: unknown[];
  let assignments: Map<string, string>;
  let canonicalNames: Map<string, string>;
  try {
    [data, assignments, canonicalNames] = await Promise.all([
      readAllPaged<unknown>(
        (from, to) =>
          supabase
            .from("transactions")
            .select("dedup_key, occurred_on, merchant, description, amount, category")
            .eq("user_id", userId)
            .eq("direction", "debit")
            .eq("currency", currency)
            .gte("occurred_on", `${month}-01`)
            .lt("occurred_on", nextMonthStart(month))
            .lte("occurred_on", asOf)
            .order("occurred_on", { ascending: false })
            .order("dedup_key", { ascending: true })
            .range(from, to),
        "budget-drill",
      ),
      readCategoryAssignments(supabase, userId),
      readCanonicalCategoryNames(supabase, userId), // FIX-2026-09-01 — fold duplicate spellings
    ]);
  } catch {
    return { ok: false }; // a query/RLS/db failure must NOT masquerade as "no transactions" (AC3)
  }
  const items: CategoryTransaction[] = data
    .map((r) => {
      const row = r as {
        dedup_key: string;
        occurred_on: string;
        merchant: string | null;
        description: string;
        amount: number | string;
        category: string | null;
      };
      const resolved =
        canonicalDisplayName(effectiveCategory(row.category, assignments.get(row.dedup_key)), canonicalNames) ?? "";
      return {
        dedupKey: row.dedup_key,
        occurredOn: row.occurred_on,
        merchant: row.merchant,
        description: row.description,
        amount: Number(row.amount),
        category: resolved,
      };
    })
    .filter((it) => it.category === category); // "" = the null-category "Other" bucket
  const total = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  return { ok: true, items, total };
}
