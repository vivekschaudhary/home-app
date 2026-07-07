// WLT-27-6 AC-6 — Multi-currency isolation: USD and EUR imports do not mix.
// regression: false  e2e: true
//
// Verifies that importing into a USD account tags transactions currency='USD',
// importing into a EUR account tags transactions currency='EUR', and the two
// datasets are fully isolated in the database (no cross-currency rows).
//
// The `readSpendingForBudgets` function (WLT-27-1) filters by `.eq("currency",
// activeCurrency)`, so a correct currency tag on each transaction is the
// prerequisite for all per-currency spending surfaces to work correctly.
//
// NOTE (UI): AC-6 also specifies navigating to the budget page with ?currency=USD
// and ?currency=EUR to verify the UI shows only the right amounts. That portion
// requires the RegionSwitcher (WLT-27-5, gated behind MULTI_CURRENCY_ACCOUNTS_ENABLED)
// and is pending that story. The DB-level assertions here are the load-bearing gate:
// if the currency tag is wrong on import, no UI switcher can fix it.
//
// EUR account creation bypasses POST /api/accounts (which gates non-USD behind
// MULTI_CURRENCY_ACCOUNTS_ENABLED) via direct DB insert — the same pattern used
// across E2E tests for any feature-flag-gated data. The import API itself has no
// currency flag; it reads currency from the account row.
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

const USD_ROWS = [
  { occurredOn: "2026-06-01", description: "USD Purchase A", amount: "10.00", direction: "debit" },
  { occurredOn: "2026-06-02", description: "USD Purchase B", amount: "20.00", direction: "debit" },
  { occurredOn: "2026-06-03", description: "USD Refund", amount: "5.00", direction: "credit" },
] as const;

const EUR_ROWS = [
  { occurredOn: "2026-06-01", description: "EUR Purchase A", amount: "8.00", direction: "debit" },
  { occurredOn: "2026-06-02", description: "EUR Purchase B", amount: "15.00", direction: "debit" },
  { occurredOn: "2026-06-03", description: "EUR Transfer In", amount: "50.00", direction: "credit" },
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

test.describe("WLT-27-6 AC-6: multi-currency isolation — USD and EUR transactions do not mix", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  let db: Client;
  let userId: string;
  let usdAccountId: string;
  let eurAccountId: string;
  const email = `e2e-wlt27-6-ac6+${Date.now()}@example.com`;
  const password = "correct horse battery staple";

  test.beforeAll(async ({ browser }) => {
    db = new Client({ connectionString: DB_URL });
    await db.connect();

    const ctx = await browser.newContext();
    const pg = await ctx.newPage();
    await signUpWithPasskey(pg, ctx, email, password);

    const uRes = await db.query("select id from auth.users where email = $1", [email]);
    userId = uRes.rows[0].id as string;

    // Seed both accounts directly via DB — bypasses feature flags so the test
    // always runs, and tests the import layer (not the account-creation API gate).
    const usdRes = await db.query(
      `insert into financial_accounts (user_id, connection_id, provider_account_id, name, kind, currency)
       values ($1, null, null, 'E2E USD Checking', 'depository', 'USD') returning id`,
      [userId],
    );
    usdAccountId = usdRes.rows[0].id as string;

    const eurRes = await db.query(
      `insert into financial_accounts (user_id, connection_id, provider_account_id, name, kind, currency)
       values ($1, null, null, 'E2E EUR Checking', 'depository', 'EUR') returning id`,
      [userId],
    );
    eurAccountId = eurRes.rows[0].id as string;

    await ctx.close();
  });

  test.afterAll(async () => {
    // AC-12: unconditional hard-delete of all test data.
    if (userId) {
      await db.query("delete from transactions where user_id = $1", [userId]);
      await db.query("delete from financial_accounts where user_id = $1", [userId]);
      await db.query("delete from auth.users where id = $1", [userId]);
    }
    await db.end();
  });

  test("USD import tags transactions currency=USD; EUR import tags currency=EUR; no cross-currency rows", async ({
    page,
    context,
  }) => {
    const cdp: CDPSession = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: WEBAUTHN_OPTIONS });

    await page.goto("/sign-in");
    await page.getByLabel(COPY.signup.emailLabel).fill(email);
    await page.getByLabel(COPY.signup.passwordLabel).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.getByRole("button", { name: /use passkey/i }).click();
    await expect(page).toHaveURL(/\/(dashboard|onboarding)/, { timeout: 15_000 });

    // Import 3 rows into the USD account.
    const usdRes = await page.request.post(`/api/accounts/${usdAccountId}/import`, {
      data: { rows: USD_ROWS },
    });
    expect(usdRes.status()).toBe(200);
    const usd = (await usdRes.json()) as { inserted: number };
    expect(usd.inserted).toBe(3);

    // Import 3 rows into the EUR account.
    const eurRes = await page.request.post(`/api/accounts/${eurAccountId}/import`, {
      data: { rows: EUR_ROWS },
    });
    expect(eurRes.status()).toBe(200);
    const eur = (await eurRes.json()) as { inserted: number };
    expect(eur.inserted).toBe(3);

    // USD account: all 3 rows have currency='USD'.
    const usdCurrRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and currency = 'USD'",
      [userId, usdAccountId],
    );
    expect(usdCurrRes.rows[0].n).toBe(3);

    // EUR account: all 3 rows have currency='EUR'.
    const eurCurrRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and currency = 'EUR'",
      [userId, eurAccountId],
    );
    expect(eurCurrRes.rows[0].n).toBe(3);

    // Cross-currency isolation: no EUR rows in the USD account.
    const noEurInUsdRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and currency != 'USD'",
      [userId, usdAccountId],
    );
    expect(noEurInUsdRes.rows[0].n).toBe(0);

    // Cross-currency isolation: no USD rows in the EUR account.
    const noUsdInEurRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and account_id = $2 and currency != 'EUR'",
      [userId, eurAccountId],
    );
    expect(noUsdInEurRes.rows[0].n).toBe(0);

    // Total transaction count = 6 (3 USD + 3 EUR — no mixing, no duplication).
    const totalRes = await db.query(
      "select count(*)::int as n from transactions where user_id = $1 and removed_at is null",
      [userId],
    );
    expect(totalRes.rows[0].n).toBe(6);
  });
});
