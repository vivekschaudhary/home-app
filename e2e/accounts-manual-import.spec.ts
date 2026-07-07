// WLT-27-4 regression guard — COPY.manualAccount.importCta entry point on /accounts.
//
// Prior to the fix, AccountsClient never wired up CsvImportWizard: the Import
// button was absent from manual account cards so there was no way to reach the
// wizard from the accounts page UI. This suite guards that regression.
//
// Per-surface vertical: real passkey AAL2 auth → requireAal2() gate →
// RSC AccountsPage → AccountsClient hydrates + fetches manual accounts
// (GET /api/accounts, connection_id IS NULL) → renders COPY.manualAccount.importCta
// button on each card → click mounts CsvImportWizard.
//
// Gate: E2E_PASSKEY=1 + SUPABASE_DB_URL (real Supabase project required).
// Cleanup: each test creates a fresh auth.users row; hard-deleted in afterEach.
// Deleting auth.users cascades to financial_accounts — no orphaned rows remain.

import { type CDPSession, expect, test } from "@playwright/test";
import { Client } from "pg";
import { COPY } from "../app/lib/copy";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

const SIMPLE_CSV = [
  "Date,Description,Amount",
  "2026-01-01,Coffee,-4.50",
  "2026-01-02,Lunch,-12.00",
].join("\n");

test.describe("accounts page — Import transactions entry point (WLT-27-4 regression)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL + a real Supabase project to run.");

  let userEmail = "";

  test.beforeEach(async ({ page, context }) => {
    userEmail = `e2e-import-entry+${Date.now()}@example.com`;
    const password = "correct horse battery staple";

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

    // Real AAL2 sign-up — satisfies [per-surface-vertical-test].
    await page.goto("/sign-up");
    await page.getByLabel(COPY.signup.emailLabel).fill(userEmail);
    await page.getByLabel(COPY.signup.passwordLabel).fill(password);
    await page.getByRole("button", { name: COPY.signup.cta }).click();
    await expect(
      page.getByRole("heading", { name: COPY.mfaEnroll.title }),
    ).toBeVisible();
    await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
    await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
  });

  test.afterEach(async () => {
    if (!userEmail) return;
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      // Hard-delete cascades to financial_accounts — no orphaned rows in the shared DB.
      await db.query("delete from auth.users where email = $1", [userEmail]);
    } finally {
      await db.end();
      userEmail = "";
    }
  });

  // ── Per-surface vertical ─────────────────────────────────────────────────────
  // Real auth → requireAal2 → RSC AccountsPage → AccountsClient hydrates →
  // GET /api/accounts (connection_id IS NULL) returns the manual account →
  // COPY.manualAccount.importCta button renders. This is the direct regression guard
  // for the WLT-27-4 fix.
  test("manual account card renders 'Import transactions' button on /accounts", async ({
    page,
  }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await expect(page.getByText("Apple Card")).toBeVisible({ timeout: 15_000 });

      // Core regression guard: button was absent before the fix.
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toBeVisible();
    } finally {
      await db.end();
    }
  });

  // ── Navigation: button opens wizard ─────────────────────────────────────────

  test("clicking 'Import transactions' opens CSV wizard at step 1", async ({ page }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await expect(
        page.getByRole("button", { name: COPY.manualAccount.importCta }),
      ).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();

      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible();
      await expect(page.getByText(COPY.csvWizard.stepIndicator.replace("{step}", "1"))).toBeVisible();
      await expect(page.getByText(COPY.csvWizard.rowCapNotice)).toBeVisible();
    } finally {
      await db.end();
    }
  });

  // ── Failure path: Cancel closes wizard ──────────────────────────────────────

  test("Cancel from step 1 dismisses wizard and returns to accounts list", async ({ page }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();
      await expect(
        page.getByRole("heading", { name: COPY.csvWizard.step1Title }),
      ).toBeVisible({ timeout: 10_000 });

      await page.getByRole("button", { name: COPY.csvWizard.cancel }).click();

      // Wizard unmounts; accounts list is intact.
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).not.toBeVisible();
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toBeVisible();
    } finally {
      await db.end();
    }
  });

  // ── Full happy path: upload → map → preview → confirm → Done ────────────────

  test("complete import via /accounts entry point: wizard posts to the correct account UUID", async ({
    page,
  }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    let accountId: string;
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      const r = await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')
         returning id`,
        [userId],
      );
      accountId = r.rows[0].id as string;
    } finally {
      await db.end();
    }

    let interceptedAccountId: string | null = null;

    // Intercept to verify the wizard uses the real DB account UUID (not a synthetic ID).
    // The real handler correctness is tested in csv-import-api.spec.ts.
    await page.route(`**/api/accounts/${accountId}/import`, (route) => {
      interceptedAccountId = accountId;
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ inserted: 2, superseded: 0, removed: 0 }),
      });
    });

    await page.goto("/accounts");
    await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({ timeout: 10_000 });

    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "transactions.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(SIMPLE_CSV),
    });
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();
    await page.getByLabel(COPY.csvWizard.mapDate).selectOption("Date");
    await page.getByLabel(COPY.csvWizard.mapDescription).selectOption("Description");
    await page.getByLabel(COPY.csvWizard.mapAmount).selectOption("Amount");
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();
    await page.getByRole("button", { name: COPY.csvWizard.importCta.replace("{count}", "2") }).click();

    await expect(
      page.getByText(COPY.csvWizard.successSummary.replace("{inserted}", "2").replace("{superseded}", "0")),
    ).toBeVisible({ timeout: 10_000 });

    // Verify wizard routed to the real account UUID.
    expect(interceptedAccountId).toBe(accountId);

    // Done → wizard dismissed, accounts list still visible.
    await page.getByRole("button", { name: COPY.csvWizard.doneCta }).click();
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).not.toBeVisible();
    await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toBeVisible();
  });

  // ── Edge case: Plaid accounts do NOT show Import button ─────────────────────

  test("Plaid-connected account does not show 'Import transactions' button", async ({
    page,
  }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      const conn = await db.query(
        `insert into account_connections
           (user_id, provider, provider_connection_id, vault_token_ref, institution_name)
         values ($1, 'plaid', $2, gen_random_uuid(), 'First National Bank') returning id`,
        [userId, `e2e-plaid-${Date.now()}`],
      );
      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency,
            balance_current, balance_updated_at)
         values ($1, $2, 'acc-plaid', 'Everyday Checking', 'depository', 'USD', 1000.00, now())`,
        [userId, conn.rows[0].id],
      );

      await page.goto("/accounts");
      await expect(page.getByText("Everyday Checking")).toBeVisible({ timeout: 15_000 });

      // Connected accounts have "Disconnect", not COPY.manualAccount.importCta.
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toHaveCount(0);
    } finally {
      await db.end();
    }
  });

  // ── Edge case: multiple manual accounts each get their own import button ─────

  test("two manual accounts each have their own 'Import transactions' button", async ({
    page,
  }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values
           ($1, null, null, 'Apple Card', 'credit', 'USD'),
           ($1, null, null, 'Savings Account', 'depository', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await expect(page.getByText("Apple Card")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Savings Account")).toBeVisible();

      // One import button per manual account.
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toHaveCount(2);
    } finally {
      await db.end();
    }
  });

  // ── X close button and backdrop dismiss ─────────────────────────────────────
  // Guards the fix in dfc79f1: the wizard popup now has an X close button and
  // backdrop click-to-close. Neither existed before; these ensure they work.

  test("X close button dismisses wizard without navigating away", async ({ page }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({
        timeout: 10_000,
      });

      // Click the X button (aria-label = COPY.csvWizard.closeLabel from COPY.csvWizard.closeLabel).
      await page.getByRole("button", { name: COPY.csvWizard.closeLabel }).click();

      // Wizard unmounts; accounts list is intact.
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).not.toBeVisible();
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toBeVisible();
    } finally {
      await db.end();
    }
  });

  test("clicking backdrop outside the wizard panel dismisses the wizard", async ({ page }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.goto("/accounts");
      await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({
        timeout: 10_000,
      });

      // Click in the top-left corner of the full-screen backdrop (well outside
      // the max-w-2xl centered panel). The onClick guard checks
      // e.target === e.currentTarget so only the backdrop layer itself triggers close.
      await page.locator('[role="dialog"][aria-labelledby="csv-wizard-title"]').click({
        position: { x: 5, y: 5 },
      });

      // Wizard unmounts; accounts list is intact.
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).not.toBeVisible();
      await expect(page.getByRole("button", { name: COPY.manualAccount.importCta })).toBeVisible();
    } finally {
      await db.end();
    }
  });

  // ── Cross-surface: mobile viewport ─────────────────────────────────────────

  test("mobile (375 px): Import button and wizard step 1 are reachable and operable", async ({
    page,
  }) => {
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      const u = await db.query("select id from auth.users where email = $1", [userEmail]);
      const userId = u.rows[0].id;

      await db.query(
        `insert into financial_accounts
           (user_id, connection_id, provider_account_id, name, kind, currency)
         values ($1, null, null, 'Apple Card', 'credit', 'USD')`,
        [userId],
      );

      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/accounts");
      await expect(
        page.getByRole("button", { name: COPY.manualAccount.importCta }),
      ).toBeVisible({ timeout: 15_000 });

      await page.getByRole("button", { name: COPY.manualAccount.importCta }).click();
      await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible();

      // File upload works at mobile width.
      await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
        name: "transactions.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(SIMPLE_CSV),
      });
      await expect(page.getByText(COPY.csvWizard.rowCountInfo.replace("{count}", "2"))).toBeVisible();
      await expect(page.getByRole("button", { name: COPY.csvWizard.next })).toBeEnabled();
    } finally {
      await db.end();
    }
  });
});
