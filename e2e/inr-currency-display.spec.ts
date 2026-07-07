// Regression guard for two bugs fixed in fix/go-transactions-filter-transactions-inr-:
//
// Bug 1 — Wrong currency symbol for INR:
//   money() hardcoded currency:'USD' so INR amounts rendered "$" instead of "₹".
//   Fix: thread row.currency through money() and amountDisplay().
//
// Bug 2 — Stale rows after currency switch:
//   RegionSwitcher's router.push triggered an RSC re-render with new `initial` props
//   but the already-mounted TransactionsClient kept its useState rows (old currency).
//   Fix: key={activeCurrency} on TransactionsClient in page.tsx — React remounts the
//   component (and clears all state) whenever the active currency changes.
//
// Both tests run against the real session → RSC → RLS → rendered-rows path.
// Gated: E2E_PASSKEY=1 + SUPABASE_DB_URL + MULTI_CURRENCY_ACCOUNTS_ENABLED=true
// (MULTI_CURRENCY_ACCOUNTS_ENABLED is set in playwright.config.ts's webServer env).

import { type BrowserContext, type CDPSession, type Page, expect, test } from "@playwright/test";
import { Client } from "pg";
import { COPY } from "@/app/lib/copy";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL as string;

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

async function addPasskeyAuthenticator(page: Page, context: BrowserContext): Promise<void> {
  const cdp: CDPSession = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function signUpWithPasskey(page: Page, context: BrowserContext, email: string, password: string): Promise<void> {
  await addPasskeyAuthenticator(page, context);
  await page.goto("/sign-up");
  await page.getByLabel(COPY.signup.emailLabel).fill(email);
  await page.getByLabel(COPY.signup.passwordLabel).fill(password);
  await page.getByRole("button", { name: COPY.signup.cta }).click();
  await expect(page.getByRole("heading", { name: COPY.mfaEnroll.title })).toBeVisible();
  await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
  await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
}

test.describe("INR currency display regressions", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  // ── Bug 1: INR amount shows ₹ not $ ─────────────────────────────────────────
  //
  // Before the fix money() always called Intl.NumberFormat with currency:'USD',
  // so ₹1,500 appeared as $1,500. This test verifies the correct symbol.
  test("INR transactions render ₹ symbol (not $) in the transactions table", async ({ page, context }) => {
    const email = `e2e-inr-symbol+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

    await signUpWithPasskey(page, context, email, password);

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Seed an INR account and a USD account so the RegionSwitcher renders
      // (currencies.length must be > 1) and the default (USD) view is clean.
      const accts = await db.query(
        `insert into financial_accounts
           (user_id, name, kind, currency, balance_current, balance_updated_at)
         values
           ($1,'INR Savings','depository','INR',50000,now()),
           ($1,'USD Checking','depository','USD',1000,now())
         returning id, name`,
        [userId],
      );
      const inrAccountId = accts.rows.find((r: { id: string; name: string }) => r.name === "INR Savings")!.id as string;
      const usdAccountId = accts.rows.find((r: { id: string; name: string }) => r.name === "USD Checking")!.id as string;

      // Seed one INR transaction (amount 1500) and one USD transaction (amount 42)
      // so we can assert the right symbol appears for each.
      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values
           ($1,$2,'manual','e2e-inr-sym-inr','inr-sym-inr',1500,'debit','INR','Chai Wala','Tea purchase','FOOD_AND_DRINK',false,$3),
           ($1,$4,'manual','e2e-inr-sym-usd','inr-sym-usd',42,'debit','USD','Coffee Co','Coffee purchase','FOOD_AND_DRINK',false,$3)`,
        [userId, inrAccountId, isoDay(0), usdAccountId],
      );

      // Navigate to the INR currency view.
      await page.goto("/transactions?currency=INR");
      await expect(page.getByRole("heading", { name: COPY.transactions.title })).toBeVisible({ timeout: 15_000 });

      const table = page.getByRole("table", { name: COPY.transactionsA11y.list });

      // The INR transaction's merchant should be visible.
      await expect(table.getByText("Chai Wala")).toBeVisible({ timeout: 10_000 });

      // The amount cell for the INR transaction must contain the ₹ symbol.
      // Intl.NumberFormat('en-US', {style:'currency', currency:'INR'}) formats
      // 1500 as "₹1,500.00".
      const inrRow = table.getByRole("row").filter({ hasText: "Chai Wala" });
      await expect(inrRow).toContainText("₹");
      // Regression: the old bug would show "$" — assert it is absent.
      await expect(inrRow).not.toContainText("$");

      // USD transactions must NOT appear in the INR view.
      await expect(table.getByText("Coffee Co")).toHaveCount(0);
    } finally {
      // Hard-delete all test data (AC-12 cleanup).
      const u = await db.query("select id from auth.users where email = $1", [email]);
      if (u.rows.length > 0) {
        const userId = u.rows[0].id as string;
        await db.query("delete from transactions where user_id = $1", [userId]);
        await db.query("delete from financial_accounts where user_id = $1", [userId]);
        await db.query("delete from auth.users where id = $1", [userId]);
      }
      await db.end();
    }
  });

  // ── Bug 2: currency switch clears stale client state ─────────────────────────
  //
  // Before the fix TransactionsClient's useState kept the prior currency's rows
  // even after router.push delivered new RSC `initial` props — so switching USD→INR
  // could still show USD rows. The key={activeCurrency} prop remounts the component.
  test("switching currency via RegionSwitcher shows the new currency's rows (not stale prior rows)", async ({
    page,
    context,
  }) => {
    const email = `e2e-inr-stale+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

    await signUpWithPasskey(page, context, email, password);

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Seed USD + INR accounts so RegionSwitcher renders with both options.
      const accts = await db.query(
        `insert into financial_accounts
           (user_id, name, kind, currency, balance_current, balance_updated_at)
         values
           ($1,'USD Wallet','depository','USD',2000,now()),
           ($1,'INR Account','depository','INR',80000,now())
         returning id, name`,
        [userId],
      );
      const usdAccountId = accts.rows.find((r: { id: string; name: string }) => r.name === "USD Wallet")!.id as string;
      const inrAccountId = accts.rows.find((r: { id: string; name: string }) => r.name === "INR Account")!.id as string;

      // Distinct, identifiable merchants per currency so we can assert visibility.
      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values
           ($1,$2,'manual','e2e-inr-stale-usd','stale-usd',100,'debit','USD','USD Merchant','USD tx','SHOPPING',false,$3),
           ($1,$4,'manual','e2e-inr-stale-inr','stale-inr',5000,'debit','INR','INR Merchant','INR tx','SHOPPING',false,$3)`,
        [userId, usdAccountId, isoDay(0), inrAccountId],
      );

      // ── Start on the USD view (default) ──────────────────────────────────────
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: COPY.transactions.title })).toBeVisible({ timeout: 15_000 });

      const table = page.getByRole("table", { name: COPY.transactionsA11y.list });
      // USD merchant visible; INR merchant not in USD view.
      await expect(table.getByText("USD Merchant")).toBeVisible({ timeout: 10_000 });
      await expect(table.getByText("INR Merchant")).toHaveCount(0);

      // ── Switch to INR via the RegionSwitcher ─────────────────────────────────
      const switcher = page.getByLabel(COPY.regionSwitcher.ariaLabel);
      await expect(switcher).toBeVisible();
      await switcher.selectOption("INR");
      await expect(page).toHaveURL(/[?&]currency=INR/, { timeout: 10_000 });

      // After the switch the component remounts (key={activeCurrency}) and
      // reinitialises state from the new RSC `initial` props — INR rows visible,
      // USD rows gone (regression: old code kept the USD rows in useState).
      await expect(table.getByText("INR Merchant")).toBeVisible({ timeout: 10_000 });
      await expect(table.getByText("USD Merchant")).toHaveCount(0);

      // ── Switch back to USD ────────────────────────────────────────────────────
      await switcher.selectOption("USD");
      await expect(page).toHaveURL(/[?&]currency=USD/, { timeout: 10_000 });

      // USD rows restored; INR rows gone (confirms remount on every switch).
      await expect(table.getByText("USD Merchant")).toBeVisible({ timeout: 10_000 });
      await expect(table.getByText("INR Merchant")).toHaveCount(0);
    } finally {
      // Hard-delete all test data (AC-12 cleanup).
      const u = await db.query("select id from auth.users where email = $1", [email]);
      if (u.rows.length > 0) {
        const userId = u.rows[0].id as string;
        await db.query("delete from transactions where user_id = $1", [userId]);
        await db.query("delete from financial_accounts where user_id = $1", [userId]);
        await db.query("delete from auth.users where id = $1", [userId]);
      }
      await db.end();
    }
  });

  // ── Failure path: INR view with no INR transactions shows empty state ─────────
  test("INR view with no INR transactions shows empty state (not stale USD rows)", async ({
    page,
    context,
  }) => {
    const email = `e2e-inr-empty+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

    await signUpWithPasskey(page, context, email, password);

    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // Seed USD account (with a transaction) + empty INR account so the
      // switcher renders but switching to INR yields zero rows.
      const accts = await db.query(
        `insert into financial_accounts
           (user_id, name, kind, currency, balance_current, balance_updated_at)
         values
           ($1,'USD Only Checking','depository','USD',500,now()),
           ($1,'Empty INR Account','depository','INR',0,now())
         returning id, name`,
        [userId],
      );
      const usdAccountId = accts.rows.find((r: { id: string; name: string }) => r.name === "USD Only Checking")!.id as string;

      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values
           ($1,$2,'manual','e2e-inr-empty-usd','empty-usd',25,'debit','USD','USD Solo Shop','USD only tx','SHOPPING',false,$3)`,
        [userId, usdAccountId, isoDay(0)],
      );

      // Start on USD view — USD transaction visible.
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: COPY.transactions.title })).toBeVisible({ timeout: 15_000 });
      const table = page.getByRole("table", { name: COPY.transactionsA11y.list });
      await expect(table.getByText("USD Solo Shop")).toBeVisible({ timeout: 10_000 });

      // Switch to INR — no INR transactions; the USD row must NOT appear (no stale state).
      await page.getByLabel(COPY.regionSwitcher.ariaLabel).selectOption("INR");
      await expect(page).toHaveURL(/[?&]currency=INR/, { timeout: 10_000 });
      await expect(table.getByText("USD Solo Shop")).toHaveCount(0, { timeout: 10_000 });
    } finally {
      // Hard-delete all test data (AC-12 cleanup).
      const u = await db.query("select id from auth.users where email = $1", [email]);
      if (u.rows.length > 0) {
        const userId = u.rows[0].id as string;
        await db.query("delete from transactions where user_id = $1", [userId]);
        await db.query("delete from financial_accounts where user_id = $1", [userId]);
        await db.query("delete from auth.users where id = $1", [userId]);
      }
      await db.end();
    }
  });
});
