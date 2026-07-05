import { randomUUID } from "crypto";
import { type BrowserContext, type CDPSession, type Page, expect, test } from "@playwright/test";
import { Client } from "pg";

// WLT-28-B/C — Debt Tracker, REAL-PATH (the [real-path-integration-coverage]
// mandate). Drives the actual /debt RSC and /transactions candidate badge under
// real authenticated sessions so every owner-scoped read goes:
//   session → createServerSupabase → RLS (debts_select_own / transaction_flags)
//   → rendered rows
// and every write round-trips:
//   form → fetch("/api/debts") → RLS insert/update/delete → DB.
//
// Candidate acceptance test uses a UUID dedup_key so sourceFlagId UUID check in
// the API route passes and the full accept flow (debt created + flag flipped
// source='user') is exercised. Gated on E2E_PASSKEY=1 + SUPABASE_DB_URL like
// all other passkey specs.
const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

async function addPasskeyAuthenticator(page: Page, context: BrowserContext): Promise<void> {
  const client: CDPSession = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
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
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Secure your account with a passkey" })).toBeVisible();
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
}

test.describe("debt tracker — manual CRUD, validation, and owner isolation (WLT-28-C)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL + a real Supabase project to run.");

  test("real session → empty state, form validation, add + edit + delete, persist on reload, second user isolated", async ({
    browser,
    page,
    context,
  }) => {
    const email = `e2e-debt-crud-u1+${Date.now()}@example.com`;
    const otherEmail = `e2e-debt-crud-u2+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

    await signUpWithPasskey(page, context, email, password);

    const db = new Client({ connectionString: DB_URL });
    let otherContext: BrowserContext | null = null;
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      // EMPTY STATE: first visit, no debts yet.
      await page.goto("/debt");
      await expect(page.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("A clear picture of what you owe and how you're paying it down.")).toBeVisible();
      await expect(page.getByText("No debts tracked yet")).toBeVisible();
      await expect(page.getByText("Spot a debt payment in your transactions and add it, or add a debt manually to start tracking.")).toBeVisible();
      await expect(page.getByRole("link", { name: "Go to transactions" })).toBeVisible();

      // BNPL BANNER: should appear on first load and dismiss via "Got it".
      await expect(page.getByText("We detect installment payments from BNPL providers.")).toBeVisible();
      await page.getByRole("button", { name: "Dismiss BNPL detection note" }).click();
      await expect(page.getByText("We detect installment payments from BNPL providers.")).toHaveCount(0);

      // ADD FLOW: open the form.
      await page.getByRole("button", { name: "Add a debt manually" }).click();
      await expect(page.getByRole("heading", { name: "Add a debt" })).toBeVisible();

      // FORM VALIDATION: submit empty form → per-field errors (name, principal,
      // term, startDate; annualRate defaults to "0" and is valid).
      await page.getByRole("button", { name: "Save debt" }).click();
      await expect(page.getByText("Give this debt a name.")).toBeVisible();
      await expect(page.getByText("Enter an amount greater than 0.")).toBeVisible();
      await expect(page.getByText("Enter a term in months (e.g. 4 for a 4-month BNPL plan).")).toBeVisible();
      await expect(page.getByText("Enter a valid start date.")).toBeVisible();

      // VALID BNPL DEBT: principal=$400, 0% rate (interest-free), 4-month term,
      // start=today → outstanding = $400 (0 months elapsed → full principal).
      const today = todayUtc();
      await page.getByLabel("Name").fill("Klarna — E2E BNPL");
      await page.getByLabel("Original amount").fill("400");
      // rate is already "0", term and date need filling
      await page.getByLabel("Term (months)").fill("4");
      await page.getByLabel("Start date").fill(today);
      await page.getByRole("button", { name: "Save debt" }).click();

      // Toast confirms save.
      await expect(page.getByRole("status", { name: /Debt saved/ })).toBeVisible({ timeout: 10_000 });
      // The form collapses; the list appears.
      const list = page.getByRole("list", { name: "Your tracked debts" });
      const debtItem = list.getByRole("listitem");
      await expect(debtItem).toHaveCount(1);
      await expect(debtItem).toContainText("Klarna — E2E BNPL");
      await expect(debtItem).toContainText("Estimated outstanding");
      await expect(debtItem).toContainText("$400.00");
      await expect(debtItem).toContainText("Estimated based on your original amount, rate, and term.");

      // DB: real debt row exists, outstanding is NOT stored (only name/principal/etc).
      const debtRow = await db.query(
        "select name, principal, annual_rate, term_months, currency from debts where user_id = $1",
        [userId],
      );
      expect(debtRow.rows).toHaveLength(1);
      expect(debtRow.rows[0]).toMatchObject({
        name: "Klarna — E2E BNPL",
        principal: "400.00",
        annual_rate: "0.000000",
        term_months: 4,
        currency: "USD",
      });
      // outstanding_balance column does NOT exist (derived on read only).
      expect(Object.keys(debtRow.rows[0])).not.toContain("outstanding_balance");

      // PERSIST ON RELOAD: the real RSC read path (session → RLS → render).
      await page.goto("/debt");
      await expect(page.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      const listAfterReload = page.getByRole("list", { name: "Your tracked debts" });
      await expect(listAfterReload.getByRole("listitem")).toHaveCount(1);
      await expect(listAfterReload).toContainText("Klarna — E2E BNPL");
      await expect(listAfterReload).toContainText("$400.00");

      // EDIT: change the name.
      await page.getByRole("button", { name: "Edit Klarna — E2E BNPL" }).click();
      await expect(page.getByRole("heading", { name: "Edit debt" })).toBeVisible();
      const nameInput = page.getByLabel("Name");
      await expect(nameInput).toHaveValue("Klarna — E2E BNPL");
      await nameInput.fill("Klarna — E2E BNPL Updated");
      await page.getByRole("button", { name: "Save debt" }).click();
      await expect(page.getByRole("status", { name: /Debt saved/ })).toBeVisible({ timeout: 10_000 });
      await expect(listAfterReload).toContainText("Klarna — E2E BNPL Updated");
      await expect(listAfterReload).not.toContainText("Klarna — E2E BNPL");

      // Reload again → updated name persists.
      await page.goto("/debt");
      await expect(page.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("list", { name: "Your tracked debts" })).toContainText("Klarna — E2E BNPL Updated");

      // DELETE: remove the debt.
      await page.getByRole("button", { name: "Remove Klarna — E2E BNPL Updated from debt tracker" }).click();
      await expect(page.getByRole("status", { name: /Debt removed/ })).toBeVisible({ timeout: 10_000 });
      // Empty state reappears.
      await expect(page.getByText("No debts tracked yet")).toBeVisible({ timeout: 5_000 });
      await expect(page.getByRole("list", { name: "Your tracked debts" })).toHaveCount(0);

      // DB: debt row is gone.
      const afterDelete = await db.query("select id from debts where user_id = $1", [userId]);
      expect(afterDelete.rows).toHaveLength(0);

      // OWNER ISOLATION: second user signs up, visits /debt → sees empty state.
      otherContext = await browser.newContext();
      const otherPage = await otherContext.newPage();
      await signUpWithPasskey(otherPage, otherContext, otherEmail, password);

      const otherUser = await db.query("select id from auth.users where email = $1", [otherEmail]);
      expect(otherUser.rows).toHaveLength(1);
      const otherUserId = otherUser.rows[0].id as string;

      // Seed a debt for user2 directly (service-role write; read back via RLS).
      await db.query(
        `insert into debts (user_id, name, principal, annual_rate, term_months, start_date, currency)
         values ($1, 'User Two Mortgage', 200000, 0.065, 360, $2, 'USD')`,
        [otherUserId, todayUtc()],
      );

      await otherPage.goto("/debt");
      await expect(otherPage.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      await expect(otherPage.getByRole("list", { name: "Your tracked debts" })).toContainText("User Two Mortgage");
      // The $200k mortgage at 6.5% / 360 months: outstanding is close to principal
      // since just started; just verify a dollar amount renders, not zero.
      await expect(otherPage.getByText("Estimated outstanding")).toBeVisible();
      await expect(otherPage.getByText("$200,000")).toBeVisible();

      // User1 reloads → still empty; user2's debt never appears.
      await page.goto("/debt");
      await expect(page.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("No debts tracked yet")).toBeVisible();
      await expect(page.getByText("User Two Mortgage")).toHaveCount(0);

      // User2 cannot see user1's past data (user1 has no debts but the RLS policy
      // is confirmed by the clean empty-state user1 sees vs user2's own row).
      await otherPage.goto("/debt");
      await expect(otherPage.getByRole("list", { name: "Your tracked debts" })).toContainText("User Two Mortgage");
      await expect(otherPage.getByText("Klarna — E2E BNPL Updated")).toHaveCount(0);
    } finally {
      await otherContext?.close();
      await db.end();
    }
  });
});

test.describe("debt tracker — candidate badge, accept + dismiss flows, and owner isolation (WLT-28-B)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL + a real Supabase project to run.");

  test("real session → debt candidate badge renders, accept creates tracked debt + clears badge via RLS, dismiss suppresses badge, second user isolated", async ({
    browser,
    page,
    context,
  }) => {
    const email = `e2e-debt-badge-u1+${Date.now()}@example.com`;
    const otherEmail = `e2e-debt-badge-u2+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

    await signUpWithPasskey(page, context, email, password);

    const db = new Client({ connectionString: DB_URL });
    let otherContext: BrowserContext | null = null;
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [email]);
      expect(u.rows).toHaveLength(1);
      const userId = u.rows[0].id as string;

      const acct = await db.query(
        `insert into financial_accounts (user_id, name, kind, currency, balance_current, balance_updated_at)
         values ($1, 'Debt Badge Checking', 'depository', 'USD', 3000, now()) returning id`,
        [userId],
      );
      const accountId = acct.rows[0].id as string;

      // CANDIDATE SETUP — ACCEPT flow: use a UUID dedup_key so `sourceFlagId` in
      // the URL passes the UUID_RE.test() check in the API route, which allows
      // the full accept path (flag flipped source='user' after debt creation).
      const acceptFlagId = randomUUID();
      await db.query(
        `insert into transaction_flags (id, user_id, dedup_key, flag_type, source)
         values ($1, $2, $1, 'debt', 'auto')`,
        [acceptFlagId, userId],
      );
      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values ($1,$2,'plaid',$3,'debt-accept-hash',150.00,'debit','USD','Affirm','Affirm installment','LOAN_PAYMENTS',false,$4)`,
        [userId, accountId, acceptFlagId, todayUtc()],
      );

      // CANDIDATE SETUP — DISMISS flow: a second transaction + flag to test dismiss.
      const dismissFlagId = randomUUID();
      await db.query(
        `insert into transaction_flags (id, user_id, dedup_key, flag_type, source)
         values ($1, $2, $1, 'debt', 'auto')`,
        [dismissFlagId, userId],
      );
      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values ($1,$2,'plaid',$3,'debt-dismiss-hash',89.99,'debit','USD','Afterpay','Afterpay installment','LOAN_PAYMENTS',false,$4)`,
        [userId, accountId, dismissFlagId, todayUtc()],
      );

      // BADGE VISIBILITY: the transactions page must show both badges (DEBT_TRACKER_ENABLED
      // must be on in the dev server — set in playwright.config.ts).
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Debt payment detected")).toHaveCount(2);
      await expect(page.getByRole("link", { name: "Add to Debt Tracker" })).toHaveCount(2);
      await expect(page.getByRole("button", { name: "Dismiss debt candidate for Affirm" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Dismiss debt candidate for Afterpay" })).toBeVisible();

      // DISMISS FLOW: click Dismiss on the Afterpay row.
      await page.getByRole("button", { name: "Dismiss debt candidate for Afterpay" }).click();
      await expect(page.getByText("Dismissed — won't surface this one again.")).toBeVisible({ timeout: 10_000 });
      // Badge disappears from the Afterpay row immediately (optimistic UI).
      await expect(page.getByRole("button", { name: "Dismiss debt candidate for Afterpay" })).toHaveCount(0);
      // Affirm badge is unaffected.
      await expect(page.getByText("Debt payment detected")).toHaveCount(1);

      // DB: dismissed_at is set for the dismiss flag.
      const dismissedFlag = await db.query(
        "select dismissed_at is not null as dismissed from transaction_flags where id = $1",
        [dismissFlagId],
      );
      expect(dismissedFlag.rows).toEqual([{ dismissed: true }]);

      // RELOAD: dismiss persists — Afterpay badge never re-appears (source='auto'
      // + dismissed_at IS NOT NULL → excluded from readDebtCandidateKeys).
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Debt payment detected")).toHaveCount(1);
      await expect(page.getByRole("button", { name: "Dismiss debt candidate for Afterpay" })).toHaveCount(0);

      // ACCEPT FLOW: click "Add to Debt Tracker" on the Affirm row → navigates
      // to /debt/new with the flag's UUID as sourceFlagId.
      await page.getByRole("link", { name: "Add to Debt Tracker" }).click();
      await expect(page).toHaveURL(new RegExp(`/debt/new.*sourceFlagId=${acceptFlagId}`), { timeout: 10_000 });
      await expect(page.getByRole("heading", { name: "Add a debt" })).toBeVisible();

      // Context line shows detected amount + merchant (RSC pre-fill from query params).
      await expect(page.getByText(/Detected payment:.*\$150\.00.*from Affirm/)).toBeVisible();

      // Name field pre-filled with merchant name.
      await expect(page.getByLabel("Name")).toHaveValue("Affirm");

      // Fill remaining required fields: principal matches detected charge, 0% BNPL,
      // 6 months, start=today → outstanding = $150.00 (0 months elapsed).
      const today = todayUtc();
      await page.getByLabel("Original amount").fill("150");
      await page.getByLabel("Term (months)").fill("6");
      await page.getByLabel("Start date").fill(today);
      await page.getByRole("button", { name: "Save debt" }).click();

      // On success the form navigates to /debt (no onSaved prop on the /debt/new page).
      await expect(page).toHaveURL(/\/debt$/, { timeout: 15_000 });
      await expect(page.getByRole("heading", { name: "Debt Tracker" })).toBeVisible();

      // Debt appears in the tracker with correct name + outstanding balance.
      const list = page.getByRole("list", { name: "Your tracked debts" });
      await expect(list.getByRole("listitem")).toHaveCount(1);
      await expect(list).toContainText("Affirm");
      await expect(list).toContainText("$150.00");

      // DB: debt row exists with correct values.
      const debtRow = await db.query(
        "select name, principal::float, annual_rate::float, term_months, currency, source_flag_id from debts where user_id = $1",
        [userId],
      );
      expect(debtRow.rows).toHaveLength(1);
      expect(debtRow.rows[0]).toMatchObject({
        name: "Affirm",
        principal: 150,
        annual_rate: 0,
        term_months: 6,
        currency: "USD",
        source_flag_id: acceptFlagId,
      });

      // DB: accept flow — transaction_flags.source flipped to 'user' to clear
      // the badge (readDebtCandidateKeys only returns source='auto' rows).
      const acceptedFlag = await db.query(
        "select source, dismissed_at is null as open from transaction_flags where id = $1",
        [acceptFlagId],
      );
      expect(acceptedFlag.rows).toEqual([{ source: "user", open: true }]);

      // BADGE CLEARED: /transactions no longer shows the badge for the Affirm row
      // (source='user' excludes it from readDebtCandidateKeys).
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Debt payment detected")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Add to Debt Tracker" })).toHaveCount(0);

      // DELETE does NOT re-surface the badge: deleting the debt keeps the flag
      // source='user', so the badge stays gone even after the debt is removed.
      await page.goto("/debt");
      await expect(page.getByRole("button", { name: "Remove Affirm from debt tracker" })).toBeVisible({ timeout: 10_000 });
      await page.getByRole("button", { name: "Remove Affirm from debt tracker" }).click();
      await expect(page.getByRole("status", { name: /Debt removed/ })).toBeVisible({ timeout: 10_000 });

      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      // Still no badge — delete must not re-surface it.
      await expect(page.getByText("Debt payment detected")).toHaveCount(0);

      const flagAfterDelete = await db.query(
        "select source from transaction_flags where id = $1",
        [acceptFlagId],
      );
      expect(flagAfterDelete.rows).toEqual([{ source: "user" }]);

      // OWNER ISOLATION: second user has no flags → no badges; no debts → empty tracker.
      otherContext = await browser.newContext();
      const otherPage = await otherContext.newPage();
      await signUpWithPasskey(otherPage, otherContext, otherEmail, password);

      const otherUser = await db.query("select id from auth.users where email = $1", [otherEmail]);
      expect(otherUser.rows).toHaveLength(1);
      const otherUserId = otherUser.rows[0].id as string;

      const otherAcct = await db.query(
        `insert into financial_accounts (user_id, name, kind, currency, balance_current, balance_updated_at)
         values ($1, 'Other Debt Checking', 'depository', 'USD', 1500, now()) returning id`,
        [otherUserId],
      );
      const otherAccountId = otherAcct.rows[0].id as string;
      await db.query(
        `insert into transactions
           (user_id, account_id, source, dedup_key, content_hash, amount, direction, currency, merchant, description, category, pending, occurred_on)
         values ($1,$2,'plaid','e2e-debt-other','other-debt-hash',75.00,'debit','USD','Other Lender','Other lender charge','LOAN_PAYMENTS',false,$3)`,
        [otherUserId, otherAccountId, todayUtc()],
      );
      // user2 has NO transaction_flags for this transaction.

      await otherPage.goto("/transactions");
      await expect(otherPage.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      // user2's transaction shows but no debt badge (no flag seeded for user2).
      await expect(otherPage.getByText("Debt payment detected")).toHaveCount(0);
      await expect(otherPage.getByText("Affirm")).toHaveCount(0);
      await expect(otherPage.getByText("Afterpay")).toHaveCount(0);

      await otherPage.goto("/debt");
      await expect(otherPage.getByRole("heading", { name: "Debt Tracker" })).toBeVisible({ timeout: 15_000 });
      await expect(otherPage.getByText("No debts tracked yet")).toBeVisible();
      // user1's accepted debt (already deleted) was never visible to user2.

      // User1's transaction list is unaffected by user2's visit.
      await page.goto("/transactions");
      await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Debt payment detected")).toHaveCount(0);
      await expect(page.getByText("Other Lender")).toHaveCount(0);
      await expect(page.getByText("Other Debt Checking")).toHaveCount(0);
    } finally {
      await otherContext?.close();
      await db.end();
    }
  });
});
