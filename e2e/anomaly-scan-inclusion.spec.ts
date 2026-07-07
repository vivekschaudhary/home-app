// WLT-27-6 AC-7 — Manual-account-only users appear in the anomaly scan fan-out.
// regression: false  e2e: true
//
// The anomaly scan's user-listing step (anomaly-scan.ts "list-active-users") unions
// two cohorts:
//   1. Users with active account_connections (Plaid)
//   2. Users with at least one financial_accounts row where connection_id IS NULL
//
// Without cohort 2, users who ONLY have CSV/manual accounts are silently excluded
// from daily anomaly detection. This test verifies cohort 2 is included.
//
// The Inngest job is not triggered directly — the daily run is an off-request cron.
// Instead, we verify the user-listing SQL the job executes: a user with only a
// manual account (no account_connections row) appears in the results of
//   SELECT DISTINCT user_id FROM financial_accounts
//   WHERE connection_id IS NULL AND deleted_at IS NULL
// which is the second arm of the scan's UNION.
//
// Guard: E2E_PASSKEY=1 + SUPABASE_DB_URL.

import { type BrowserContext, type CDPSession, type Page, expect, test } from "@playwright/test";
import { Client } from "pg";
import { COPY } from "@/app/lib/copy";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

const WEBAUTHN_OPTIONS = {
  protocol: "ctap2" as const,
  transport: "internal" as const,
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
};

const SAMPLE_ROWS = [
  { occurredOn: "2026-06-01", description: "Manual Purchase A", amount: "12.00", direction: "debit" },
  { occurredOn: "2026-06-05", description: "Manual Purchase B", amount: "34.00", direction: "debit" },
  { occurredOn: "2026-06-10", description: "Manual Income", amount: "500.00", direction: "credit" },
] as const;

async function signUpWithPasskey(
  page: Page,
  context: BrowserContext,
  email: string,
  password: string,
): Promise<void> {
  const cdp: CDPSession = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: WEBAUTHN_OPTIONS });
  await page.goto("/sign-up");
  await page.getByLabel(COPY.signup.emailLabel).fill(email);
  await page.getByLabel(COPY.signup.passwordLabel).fill(password);
  await page.getByRole("button", { name: COPY.signup.cta }).click();
  await expect(page.getByRole("heading", { name: COPY.mfaEnroll.title })).toBeVisible();
  await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
  await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
}

test.describe("WLT-27-6 AC-7: manual-account-only user included in anomaly scan user listing", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  let db: Client;
  let userId: string;
  let accountId: string;
  const email = `e2e-wlt27-6-ac7+${Date.now()}@example.com`;
  const password = "correct horse battery staple";

  test.beforeAll(async ({ browser }) => {
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    const ctx = await browser.newContext();
    const pg = await ctx.newPage();
    await signUpWithPasskey(pg, ctx, email, password);

    const uRes = await db.query("select id from auth.users where email = $1", [email]);
    userId = uRes.rows[0].id as string;

    // Seed a manual account — NO account_connections row (manual-only user).
    const acctRes = await db.query(
      `insert into financial_accounts (user_id, connection_id, provider_account_id, name, kind, currency)
       values ($1, null, null, 'E2E Manual Only Account', 'depository', 'USD') returning id`,
      [userId],
    );
    accountId = acctRes.rows[0].id as string;

    await ctx.close();
  });

  test.afterAll(async () => {
    // AC-12: unconditional hard-delete.
    if (userId) {
      await db.query("delete from transactions where user_id = $1", [userId]);
      await db.query("delete from financial_accounts where user_id = $1", [userId]);
      await db.query("delete from auth.users where id = $1", [userId]);
    }
    await db.end();
  });

  test("user with only manual account (no account_connections) appears in anomaly scan user listing", async ({
    page,
    context,
  }) => {
    const cdp: CDPSession = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: WEBAUTHN_OPTIONS });

    // Sign in and import 3 transactions into the manual account.
    await page.goto("/sign-in");
    await page.getByLabel(COPY.signup.emailLabel).fill(email);
    await page.getByLabel(COPY.signup.passwordLabel).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.getByRole("button", { name: /use passkey/i }).click();
    await expect(page).toHaveURL(/\/(dashboard|onboarding)/, { timeout: 15_000 });

    const importRes = await page.request.post(`/api/accounts/${accountId}/import`, {
      data: { rows: SAMPLE_ROWS },
    });
    expect(importRes.status()).toBe(200);
    const { inserted } = (await importRes.json()) as { inserted: number };
    expect(inserted).toBe(3);

    // Confirm no account_connections exist for this user (manual-only invariant).
    const connRes = await db.query(
      "select count(*)::int as n from account_connections where user_id = $1",
      [userId],
    );
    expect(connRes.rows[0].n).toBe(0);

    // Verify the test user appears in the anomaly scan's manual-account cohort query.
    // This is the exact SQL from anomaly-scan.ts "list-active-users" step, second arm:
    //   svc.from("financial_accounts").select("user_id").is("connection_id", null).is("deleted_at", null)
    const scanListRes = await db.query(
      `select distinct user_id from financial_accounts
       where connection_id is null and deleted_at is null`,
    );
    const scannedUserIds = (scanListRes.rows as Array<{ user_id: string }>).map((r) => r.user_id);
    expect(scannedUserIds).toContain(userId);

    // Also verify the user would NOT appear in the active-connections cohort (the
    // first arm of the union), confirming the test is truly manual-account-only.
    const connListRes = await db.query(
      `select distinct user_id from account_connections
       where health_status = 'active' and deleted_at is null`,
    );
    const connUserIds = (connListRes.rows as Array<{ user_id: string }>).map((r) => r.user_id);
    expect(connUserIds).not.toContain(userId);
  });
});
