// WLT-28-A — nightly debt detection job. Scans each active user's transactions for
// BNPL merchant patterns, the Plaid LOAN_PAYMENTS category, and known loan servicer
// merchant names. Writes transaction_flags(flag_type='debt', source='auto') via the
// service role — idempotent (ON CONFLICT DO NOTHING via the unique constraint).
// Cron: 0 10 * * * (10:00 UTC daily, after the 09:00 anomaly scan).
//
// Gated by DEBT_DETECTION_ENABLED env var (must equal "true") so the job can be
// registered without running during the detection-pattern calibration phase.
//
// PERFORMANCE NOTE (WLT-28 architecture OQ 4): the per-user transaction scan loads
// all debits in-memory and filters in JS. This avoids an unanchored ILIKE scan that
// doesn't use a B-tree index. At scale, EXPLAIN ANALYZE the query before enabling
// DEBT_DETECTION_ENABLED — if the transactions table grows large, a pg_trgm GIN
// index on transactions.merchant is the escalation path.

import { createServiceSupabase } from "@vc1023/passkey-2fa";
import { isDebtTransaction } from "@wealth/core";
import { inngest } from "../client";

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export const debtDetectionDaily = inngest.createFunction(
  { id: "debt-detection-daily" },
  { cron: "0 10 * * *" }, // daily 10:00 UTC (after the 09:00 anomaly scan)
  async ({ step }) => {
    if (process.env.DEBT_DETECTION_ENABLED !== "true") {
      return { asOf: todayUtc(), skipped: true, reason: "DEBT_DETECTION_ENABLED not set" };
    }

    const asOf = todayUtc();

    const userIds = await step.run("list-active-users", async () => {
      const svc = createServiceSupabase();
      const [{ data: connData }, { data: manualData }] = await Promise.all([
        svc
          .from("account_connections")
          .select("user_id")
          .eq("health_status", "active")
          .is("deleted_at", null),
        svc
          .from("financial_accounts")
          .select("user_id")
          .is("connection_id", null)
          .is("deleted_at", null),
      ]);
      const connIds = (connData ?? []).map((r) => (r as { user_id: string }).user_id);
      const manualIds = (manualData ?? []).map((r) => (r as { user_id: string }).user_id);
      return [...new Set([...connIds, ...manualIds])];
    });
    if (userIds.length === 0) return { asOf, scanned: 0, candidatesWritten: 0 };

    const { scanned, candidatesWritten } = await step.run("detect-and-write-per-user", async () => {
      const svc = createServiceSupabase();
      let nWritten = 0;

      for (const userId of userIds) {
        // Load debit transactions for this user (all time — first run catches historical BNPL).
        // Filters removed_at and superseded_by in-DB; merchant/category pattern-matching in JS.
        const { data: txRows } = await svc
          .from("transactions")
          .select("dedup_key, merchant, category")
          .eq("user_id", userId)
          .eq("direction", "debit")
          .is("removed_at", null)
          .is("superseded_by", null);

        if (!txRows || txRows.length === 0) continue;

        const candidateKeys: string[] = [];
        for (const row of txRows as { dedup_key: string; merchant: string | null; category: string | null }[]) {
          if (isDebtTransaction(row.merchant, row.category)) {
            candidateKeys.push(row.dedup_key);
          }
        }

        if (candidateKeys.length === 0) continue;

        // Idempotent upsert: ON CONFLICT (user_id, dedup_key, flag_type) DO NOTHING.
        // Skips any (dedup_key, 'debt') that already has a flag row — active, accepted,
        // OR dismissed. The unique constraint is the single source of idempotency.
        const rows = candidateKeys.map((dedup_key) => ({
          user_id: userId,
          dedup_key,
          flag_type: "debt" as const,
          source: "auto" as const,
        }));

        for (let i = 0; i < rows.length; i += 500) {
          const { error } = await svc
            .from("transaction_flags")
            .upsert(rows.slice(i, i + 500), {
              onConflict: "user_id,dedup_key,flag_type",
              ignoreDuplicates: true,
            });
          if (error) throw new Error(`[debt-detection] write failed for ${userId}: ${error.message}`);
        }
        nWritten += candidateKeys.length;
      }

      return { scanned: userIds.length, candidatesWritten: nWritten };
    });

    return { asOf, scanned, candidatesWritten };
  },
);
