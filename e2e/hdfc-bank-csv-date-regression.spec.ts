// regression: true  e2e: true
//
// Covers the 4-digit-year DD/MM/YYYY date parsing fix for INR (Indian-region) accounts.
//
// Root cause: parseDate() always treated slash-separated 4-digit-year dates as
// MM/DD/YYYY (US convention). For HDFC Bank and other Indian banks that export
// dates in DD/MM/YYYY order, an ambiguous date like "10/03/2026" (March 10) was
// stored as 2026-10-03 (October 3) — a future date the user had not reached.
//
// Fix: introduce DD_MM_CURRENCIES = new Set(["INR"]). When accountCurrency is in
// the set, parseDate() applies DD/MM/YYYY ordering for all slash-separated dates.
// Unambiguous dates (first segment > 12) are always resolved DD/MM regardless of
// currency.
//
// Tests:
//   1. happy path — ambiguous DD/MM/YYYY (both ≤ 12) on INR account
//                   → "10/03/2026" (March 10) stored as "2026-03-10"
//                   (pre-fix: stored as "2026-10-03", a 6-month future date)
//   2. happy path — unambiguous DD/MM/YYYY (first segment > 12) on INR account
//                   → "15/07/2026" (July 15) stored as "2026-07-15"
//   3. currency contrast — same ambiguous date on USD account
//                   → "10/03/2026" treated as MM/DD/YYYY → "2026-10-03"
//                   (validates the fix is currency-aware, not a global behaviour change)
//
// Gate: E2E_PASSKEY=1 + SUPABASE_DB_URL (real Supabase project required).
// Cleanup: fresh user per test, hard-deleted in afterEach.

import { type CDPSession, expect, test } from "@playwright/test";
import { COPY } from "@/app/lib/copy";
import { Client } from "pg";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

const INR_HARNESS_URL = "/csv-import-e2e?accountId=e2e-test-account&currency=INR";
const USD_HARNESS_URL = "/csv-import-e2e?accountId=e2e-test-account&currency=USD";

// HDFC Bank-style CSV: DD/MM/YYYY 4-digit-year, split debit/credit columns.
// "10/03/2026": day=10, month=03 (March), year=2026 → must become 2026-03-10 for INR.
// Pre-fix: treated as MM/DD/YYYY → 2026-10-03 (October 3, a future date).
const HDFC_CSV_AMBIGUOUS = [
  "Date,Narration,Withdrawal Amt.,Deposit Amt.",
  "10/03/2026,NEFT DR-HDFC-SALARY,10000,",
  "05/07/2026,UPI-SWIGGY,350,",
].join("\n");

// Unambiguous: first segment 15 > 12, so always DD/MM/YYYY regardless of currency.
const HDFC_CSV_UNAMBIGUOUS = [
  "Date,Narration,Withdrawal Amt.,Deposit Amt.",
  "15/07/2026,IMPS-PHONEPE,500000,",
].join("\n");

// Same ambiguous date, but imported as a USD account → must be MM/DD/YYYY.
// "10/03/2026" with USD → October 3, 2026.
const USD_CSV_AMBIGUOUS = [
  "Date,Description,Amount",
  "10/03/2026,Coffee Shop,-5.00",
].join("\n");

test.describe("HDFC Bank CSV import — DD/MM/YYYY 4-digit-year date regression (INR accounts)", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  let userEmail = "";

  test.beforeEach(async ({ page, context }) => {
    userEmail = `e2e-hdfc-date+${Date.now()}@example.com`;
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
    await expect(page.getByRole("heading", { name: COPY.mfaEnroll.title })).toBeVisible();
    await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
    await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
  });

  test.afterEach(async () => {
    if (!userEmail) return;
    const db = new Client({ connectionString: DB_URL });
    await db.connect();
    try {
      await db.query("delete from auth.users where email = $1", [userEmail]);
    } finally {
      await db.end();
      userEmail = "";
    }
  });

  // ── Happy path 1: ambiguous DD/MM/YYYY on INR account ────────────────────────
  //
  // Core regression: "10/03/2026" (March 10) must not be mangled to October 3.

  test("ambiguous DD/MM/YYYY (both segments ≤ 12) on INR account is parsed day-first → correct ISO date", async ({
    page,
  }) => {
    let capturedBody: { rows: Array<{ occurredOn: string }> } | null = null;

    await page.route("**/api/accounts/e2e-test-account/import", async (route) => {
      const body = route.request().postDataJSON() as { rows: Array<{ occurredOn: string }> };
      capturedBody = body;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ inserted: 2, superseded: 0, removed: 0 }),
      });
    });

    await page.goto(INR_HARNESS_URL);
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({ timeout: 10_000 });

    // Step 1: upload HDFC Bank CSV.
    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "hdfc-statement.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(HDFC_CSV_AMBIGUOUS),
    });
    await expect(page.getByText(COPY.csvWizard.rowCountInfo.replace("{count}", "2"))).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    // Step 2: map columns — split debit/credit mode (HDFC Bank format).
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step2Title })).toBeVisible();
    await page.getByLabel(COPY.csvWizard.mapDate).selectOption("Date");
    await page.getByLabel(COPY.csvWizard.mapDescription).selectOption("Narration");
    await page.getByLabel(COPY.csvWizard.splitToggleLabel).click();
    await page.getByLabel(COPY.csvWizard.mapDebit).selectOption("Withdrawal Amt.");
    await page.getByLabel(COPY.csvWizard.mapCredit).selectOption("Deposit Amt.");
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    // Step 3: preview.
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step3Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    // Step 4: confirm and import.
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step4Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.importCta.replace("{count}", "2") }).click();

    await expect(page.getByText(COPY.csvWizard.successSummary.replace("{inserted}", "2").replace("{superseded}", "0"))).toBeVisible({ timeout: 10_000 });

    // Pre-fix: "10/03/2026" → "2026-10-03" (October 3, wrong).
    // Post-fix: INR currency flag → DD/MM/YYYY → "2026-03-10" (March 10, correct).
    expect(capturedBody).not.toBeNull();
    const dates = capturedBody!.rows.map((r) => r.occurredOn);
    expect(dates).toContain("2026-03-10"); // "10/03/2026" → March 10
    expect(dates).toContain("2026-07-05"); // "05/07/2026" → July 5
    // No date should be malformed or use the old US-convention inversion.
    for (const d of dates) {
      expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // Regression guard: October 3 (the pre-fix wrong answer) must NOT appear.
    expect(dates).not.toContain("2026-10-03");
  });

  // ── Happy path 2: unambiguous DD/MM/YYYY (first segment > 12) ────────────────

  test("unambiguous DD/MM/YYYY (first segment > 12) on INR account is resolved correctly regardless of currency", async ({
    page,
  }) => {
    let capturedBody: { rows: Array<{ occurredOn: string }> } | null = null;

    await page.route("**/api/accounts/e2e-test-account/import", async (route) => {
      const body = route.request().postDataJSON() as { rows: Array<{ occurredOn: string }> };
      capturedBody = body;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ inserted: 1, superseded: 0, removed: 0 }),
      });
    });

    await page.goto(INR_HARNESS_URL);
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({ timeout: 10_000 });

    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "hdfc-unambiguous.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(HDFC_CSV_UNAMBIGUOUS),
    });
    await expect(page.getByText(COPY.csvWizard.rowCountInfo.replace("{count}", "1"))).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step2Title })).toBeVisible();
    await page.getByLabel(COPY.csvWizard.mapDate).selectOption("Date");
    await page.getByLabel(COPY.csvWizard.mapDescription).selectOption("Narration");
    await page.getByLabel(COPY.csvWizard.splitToggleLabel).click();
    await page.getByLabel(COPY.csvWizard.mapDebit).selectOption("Withdrawal Amt.");
    await page.getByLabel(COPY.csvWizard.mapCredit).selectOption("Deposit Amt.");
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step3Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step4Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.importCta.replace("{count}", "1") }).click();

    await expect(page.getByText(COPY.csvWizard.successSummary.replace("{inserted}", "1").replace("{superseded}", "0"))).toBeVisible({ timeout: 10_000 });

    // "15/07/2026": first segment 15 > 12 → always DD/MM/YYYY → 2026-07-15.
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.rows[0].occurredOn).toBe("2026-07-15");
  });

  // ── Currency contrast: same ambiguous date on USD account → MM/DD/YYYY ───────
  //
  // Validates the fix is currency-aware: "10/03/2026" on a USD account must still
  // be treated as MM/DD/YYYY (October 3), not changed by the INR-specific fix.

  test("same ambiguous DD/MM/YYYY date on USD account is still treated as MM/DD/YYYY (currency-aware branching)", async ({
    page,
  }) => {
    let capturedBody: { rows: Array<{ occurredOn: string }> } | null = null;

    await page.route("**/api/accounts/e2e-test-account/import", async (route) => {
      const body = route.request().postDataJSON() as { rows: Array<{ occurredOn: string }> };
      capturedBody = body;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ inserted: 1, superseded: 0, removed: 0 }),
      });
    });

    await page.goto(USD_HARNESS_URL);
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({ timeout: 10_000 });

    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "usd-statement.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(USD_CSV_AMBIGUOUS),
    });
    await expect(page.getByText(COPY.csvWizard.rowCountInfo.replace("{count}", "1"))).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step2Title })).toBeVisible();
    await page.getByLabel(COPY.csvWizard.mapDate).selectOption("Date");
    await page.getByLabel(COPY.csvWizard.mapDescription).selectOption("Description");
    await page.getByLabel(COPY.csvWizard.mapAmount).selectOption("Amount");
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step3Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    await expect(page.getByRole("heading", { name: COPY.csvWizard.step4Title })).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.importCta.replace("{count}", "1") }).click();

    await expect(page.getByText(COPY.csvWizard.successSummary.replace("{inserted}", "1").replace("{superseded}", "0"))).toBeVisible({ timeout: 10_000 });

    // "10/03/2026" on USD account → MM/DD/YYYY → October 3, 2026.
    // The INR-specific day-first fix must NOT affect USD accounts.
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.rows[0].occurredOn).toBe("2026-10-03");
  });
});
