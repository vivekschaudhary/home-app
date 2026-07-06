// WLT-28-3 — Debt detection Inngest job. Scans every active user's transactions
// for BNPL merchant-name patterns, Plaid LOAN_PAYMENTS category, and known loan
// servicer merchant names, then writes transaction_flags(flag_type='debt', source='auto').
// Runs daily at 10:00 UTC (after the 09:00 anomaly scan). Guarded by
// DEBT_DETECTION_ENABLED so the job can be registered while patterns are calibrated.
// Idempotent: ON CONFLICT DO NOTHING never duplicates or overwrites existing flags.
// NOTE (OPS-1): a new cron only runs in prod once Inngest registers it — automatic
// via .github/workflows/inngest-sync.yml on each production deploy.

import { createServiceSupabase } from "@vc1023/passkey-2fa";
import {
  BNPL_MERCHANT_PATTERNS,
  LOAN_PAYMENTS_PLAID_CATEGORY,
  LOAN_SERVICER_MERCHANT_PATTERNS,
} from "@wealth/core";
import { inngest } from "../client";

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export const debtDetectionDaily = inngest.createFunction(
  { id: "debt-detection-daily" },
  { cron: "0 10 * * *" }, // daily 10:00 UTC — after the 09:00 anomaly scan
  async ({ step }) => {
    if (process.env.DEBT_DETECTION_ENABLED !== "true") return { skipped: true };

    const asOf = todayUtc();

    const userIds = await step.run("list-active-users", async () => {
      const svc = createServiceSupabase();
      // Mirrors the anomalyScanDaily user-listing: active connections UNION
      // manual-account-only users (connection_id IS NULL — no active Plaid link).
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

    if (userIds.length === 0) return { asOf, usersScanned: 0, candidatesWritten: 0 };

    const { usersScanned, candidatesWritten } = await step.run("detect-and-write-per-user", async () => {
      const svc = createServiceSupabase();
      let nWritten = 0;

      // PostgREST or() filter: BNPL patterns OR Plaid LOAN_PAYMENTS category OR servicer patterns.
      // Syntax: "merchant.ilike.%klarna%,category.eq.LOAN_PAYMENTS,merchant.ilike.%navient%,..."
      // All patterns are already lowercase (see BNPL_MERCHANT_PATTERNS convention).
      const bnplConditions = BNPL_MERCHANT_PATTERNS.map((p) => `merchant.ilike.${p}`).join(",");
      const servicerConditions = LOAN_SERVICER_MERCHANT_PATTERNS.map((p) => `merchant.ilike.${p}`).join(",");
      const orFilter = [bnplConditions, `category.eq.${LOAN_PAYMENTS_PLAID_CATEGORY}`, servicerConditions].join(",");

      for (const userId of userIds) {
        const { data: txRows, error: txError } = await svc
          .from("transactions")
          .select("id, dedup_key, merchant, category, amount, account_id, occurred_on")
          .eq("user_id", userId)
          .is("removed_at", null)
          .is("superseded_by", null)
          .eq("direction", "debit")
          .or(orFilter);

        if (txError) throw new Error(`[debt-detection] transaction query failed: ${txError.message}`);
        if (!txRows || txRows.length === 0) continue;

        const flagRows = txRows.map((row) => ({
          user_id: userId,
          dedup_key: (row as { dedup_key: string }).dedup_key,
          flag_type: "debt" as const,
          source: "auto" as const,
        }));

        // ON CONFLICT (user_id, dedup_key, flag_type) DO NOTHING — idempotent:
        // skips any existing flag row regardless of whether it is active, dismissed
        // (dismissed_at IS NOT NULL), or user-accepted (source='user'). Never overwrites.
        const { data: inserted, error: upsertError } = await svc
          .from("transaction_flags")
          .upsert(flagRows, { onConflict: "user_id,dedup_key,flag_type", ignoreDuplicates: true })
          .select();

        if (upsertError) throw new Error(`[debt-detection] flag upsert failed: ${upsertError.message}`);
        nWritten += (inserted ?? []).length;
      }

      return { usersScanned: userIds.length, candidatesWritten: nWritten };
    });

    // AC-5: log counts only — no merchant names, amounts, or user IDs.
    return { asOf, usersScanned, candidatesWritten };
  },
);
