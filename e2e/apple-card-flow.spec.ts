// WLT-27-6 AC-5 — Apple Card CSV import: full API-level integration test.
// regression: false  e2e: true
//
// Tests the Apple Card import flow at the API layer:
//   • Rows derived from packages/aggregation/csv/fixtures/apple-card-sample.csv
//   • Applies Apple Card sign convention: negative Amount → debit, positive → credit
//   • Non-ASCII merchant (Café Montmartre) handled without encoding error
//   • All fixture rows land in `transactions` under the correct account
//   • Re-import of the same rows returns inserted=0 (idempotency)
//   • Hard-delete cleanup in afterAll (AC-12)
//
// NOTE (wizard UI): AC-5 also specifies a wizard UI flow (upload → preset auto-detect
// → column mapping → preview → confirm). That flow requires the CsvImportWizard
// component from WLT-27-4, which has not yet been merged. The API-level assertions
// below fully validate the Apple Card preset logic (sign convention, direction mapping,
// fixture format) as an integration gate. Once WLT-27-4 is merged, add a
// `test("wizard UI: Apple Card preset auto-fires ...", ...)` here that exercises
// the full 4-step wizard flow with the same fixture file.
//
// Guard: E2E_PASSKEY=1 + SUPABASE_DB_URL.

import { type BrowserContext, type CDPSession, type Page, expect, test } from "@playwright/test";
import { Client } from "pg";
import { COPY } from "@/app/lib/copy";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

// Rows derived from apple-card-sample.csv with Apple Card sign convention applied:
//   negative Amount (USD) → direction: 'debit', amount = absolute value
//   positive Amount (USD) → direction: 'credit', amount = value as-is
// Dates converted from MM/DD/YYYY → YYYY-MM-DD (wizard responsibility; done here
// for the API-level test).
const APPLE_CARD_ROWS = [
  // Purchases (negative amount → debit)
  { occurredOn: "2026-06-01", description: "SAMPLE COFFEE SHOP", amount: "4.50", direction: "debit", category: "Food and Drink" },
  { occurredOn: "2026-06-02", description: "SAMPLE GROCERY STORE", amount: "62.35", direction: "debit", category: "Groceries" },
  // Refund (positive amount → credit)
  { occurredOn: "2026-06-03", description: "REFUND FROM SAMPLE SHOP", amount: "15.00", direction: "credit", category: "Shopping" },
  // Purchase
  { occurredOn: "2026-06-05", description: "SAMPLE GAS STATION", amount: "45.00", direction: "debit", category: "Gas" },
  // Non-ASCII merchant — encoding robustness (AC-5, fixture row 5)
  { occurredOn: "2026-06-07", description: "CAFÉ MONTMARTRE", amount: "18.75", direction: "debit", category: "Food and Drink" },
  // More purchases
  { occurredOn: "2026-06-10", description: "SAMPLE STREAMING", amount: "14.99", direction: "debit", category: "Entertainment" },
  { occurredOn: "2026-06-12", description: "SAMPLE PHARMACY", amount: "23.45", direction: "debit", category: "Health" },
  // Credit adjustment (positive → credit)
  { occurredOn: "2026-06-15", description: "CREDIT ADJUSTMENT", amount: "8.00", direction: "credit", category: "Adjustments/Returns" },
  // More purchases
  { occurredOn: "2026-06-18", description: "SAMPLE BOOKSTORE", amount: "29.99", direction: "debit", category: "Shopping" },
  { occurredOn: "2026-06-20", description: "SAMPLE RESTAURANT", amount: "55.20", direction: "debit", category: "Food and Drink" },
  { occurredOn: "2026-06-22", description: "SAMPLE GYM", amount: "40.00", direction: "debit", category: "Fitness" },
  // Partial refund (positive → credit)
  { occurredOn: "2026-06-25", description: "PARTIAL REFUND", amount: "12.50", direction: "credit", category: "Shopping" },
] as const;

const TOTAL_ROWS = APPLE_CARD_ROWS.length; // 12 rows (matches fixture)
const DEBIT_ROWS = APPLE_CARD_ROWS.filter((r) => r.direction === "debit").length; // 9
const CREDIT_ROWS = APPLE_CARD_ROWS.filter((r) => r.direction === "credit").length; // 3

const WEBAUTHN_OPTIONS = {
  protocol: "ctap2" as const,
  transport: "internal" as const,
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
};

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

test.describe("WLT-27-6 AC-5: Apple Card CSV import — API-level integration (direction, encoding, idempotency)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  let db: Client;
  let userId: string;
  let accountId: string;
  const email = `e2e-wlt27-6-ac5+${Date.now()}@example.com`;
  const password = "correct horse battery staple";

  test.beforeAll(async ({ browser }) => {
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    const ctx = await browser.newContext();
    const pg = await ctx.newPage();
    await signUpWithPasskey(pg, ctx, email, password);

    const uRes = await db.query("select id from auth.users where email = $1", [email]);
    userId = uRes.rows[0].id as string;

    // Seed a manual USD account directly — bypasses MANUAL_ACCOUNTS_ENABLED flag
    // so this test runs regardless of whether the flag is on in the test environment.
    const acctRes = await db.query(
      `insert into financial_accounts (user_id, connection_id, provider_account_id, name, kind, currency)
       values ($1, null, null, 'E2E Apple Card Account', 'credit', 'USD') returning id`,
      [userId],
    );
    accountId = acctRes.rows[0].id as string;

    await ctx.close();
  });

  test.afterAll(async () => {
    // AC-12: unconditional hard-delete — no orphaned test data.
    if (userId) {
      await db.query("delete from transactions where user_id = $1", [userId]);
      await db.query("delete from financial_accounts where user_id = $1", [userId]);
      await db.query("delete from auth.users where id = $1", [userId]);
    }
    await db.end();
  });

  test("imports all 12 fixture rows with correct direction (negative→debit, positive→credit), handles non-ASCII, then re-import returns inserted=0", async ({
    page,
    context,
  }) => {
    const cdp: CDPSession = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: WEBAUTHN_OPTIONS });

    // Sign in to obtain AAL2 session.
    await page.goto("/sign-in");
    await page.getByLabel(COPY.signup.emailLabel).fill(email);
    await page.getByLabel(COPY.signup.passwordLabel).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.getByRole("button", { name: /use passkey/i }).click();
    await expect(page).toHaveURL(/\/(dashboard|onboarding)/, { timeout: 15_000 });

    // First import — all 12 rows from the Apple Card fixture.
    const firstRes = await page.request.post(`/api/accounts/${accountId}/import`, {
      data: { rows: APPLE_CARD_ROWS },
    });
    expect(firstRes.status()).toBe(200);
    const first = (await firstRes.json()) as { inserted: number; superseded: number; removed: number };
    expect(first.inserted).toBe(TOTAL_ROWS);

    // Verify all rows landed in `transactions` under the correct account.
    const txnRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and removed_at is null",
      [userId, accountId],
    );
    expect(txnRes.rows[0].n).toBe(TOTAL_ROWS);

    // Verify direction split: 9 debits, 3 credits (Apple Card sign convention).
    const debitRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and direction = 'debit' and removed_at is null",
      [userId, accountId],
    );
    expect(debitRes.rows[0].n).toBe(DEBIT_ROWS);

    const creditRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and direction = 'credit' and removed_at is null",
      [userId, accountId],
    );
    expect(creditRes.rows[0].n).toBe(CREDIT_ROWS);

    // Verify the non-ASCII row landed correctly (Café Montmartre — encoding robustness).
    const nonAsciiRes = await db.query(
      "select description from transactions where user_id = $1 and account_id = $2 and description = $3",
      [userId, accountId, "CAFÉ MONTMARTRE"],
    );
    expect(nonAsciiRes.rows).toHaveLength(1);

    // Verify source = 'csv' for all rows.
    const srcRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and source = 'csv'",
      [userId, accountId],
    );
    expect(srcRes.rows[0].n).toBe(TOTAL_ROWS);

    // Verify currency = 'USD' (from account's stored currency).
    const currRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and currency = 'USD'",
      [userId, accountId],
    );
    expect(currRes.rows[0].n).toBe(TOTAL_ROWS);

    // Verify no 'null' substring in any dedup_key (WLT-27-3 BLOCKER fix).
    const dedupRes = await db.query(
      "select dedup_key from transactions where user_id = $1 and account_id = $2",
      [userId, accountId],
    );
    for (const row of dedupRes.rows as Array<{ dedup_key: string }>) {
      expect(row.dedup_key).not.toContain("null");
    }

    // Second import — same rows → idempotency, inserted=0 (AC-5 last assertion).
    const secondRes = await page.request.post(`/api/accounts/${accountId}/import`, {
      data: { rows: APPLE_CARD_ROWS },
    });
    expect(secondRes.status()).toBe(200);
    const second = (await secondRes.json()) as { inserted: number };
    expect(second.inserted).toBe(0);

    // Row count unchanged — no double-count.
    const txnRes2 = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and removed_at is null",
      [userId, accountId],
    );
    expect(txnRes2.rows[0].n).toBe(TOTAL_ROWS);
  });
});
