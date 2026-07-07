// regression: true  e2e: true
//
// Covers the 2-digit year date parsing fix for ICICI Bank CSV imports.
//
// Root cause: parseDate() did not handle DD/MM/YY or MM/DD/YY formats (2-digit year).
// Dates like "16/04/25" passed through unchanged, causing the API to reject them
// with a 400 validation error (route validates occurredOn against /^\d{4}-\d{2}-\d{2}$/).
// After the fix, parseDate() expands 2-digit years to 4-digit ISO format.
//
// Tests:
//   1. happy path — DD/MM/YY unambiguous (day > 12) → "2025-04-16" → import succeeds
//   2. happy path — MM/DD/YY fallback (both segments ≤ 12) → "2025-07-04" → import succeeds
//   3. failure path — completely unparseable date falls through as raw → API returns 400
//                     → wizard shows discriminated server-error copy, not network-error copy
//
// Gate: E2E_PASSKEY=1 + SUPABASE_DB_URL (real Supabase project required).
// Cleanup: fresh user per test, hard-deleted in afterEach.

import { type CDPSession, expect, test } from "@playwright/test";
import { COPY } from "@/app/lib/copy";
import { Client } from "pg";

const RUN = process.env.E2E_PASSKEY === "1";
const DB_URL = process.env.SUPABASE_DB_URL;

const HARNESS_URL = "/csv-import-e2e?accountId=e2e-test-account&currency=USD";

// ICICI Bank export format — split debit/credit columns, DD/MM/YY dates.
// "16/04/25" → day=16 > 12 → unambiguous DD/MM/YY → must become 2025-04-16.
const ICICI_CSV_DDMMYY = [
  "Date,Narration,Withdrawal Amt.,Deposit Amt.",
  "16/04/25,UPI-SPOTIFY,179,",
  "23/03/25,SWIGGY ORDER,350,",
].join("\n");

// Ambiguous 2-digit year — both segments ≤ 12 → fall back to MM/DD/YY convention.
// "07/04/25" → MM=07, DD=04 → 2025-07-04.
const AMBIGUOUS_MMDDYY_CSV = [
  "Date,Description,Amount",
  "07/04/25,Coffee,-5.00",
].join("\n");

// A date format that parseDate() cannot recognise (not ISO, not slash-separated).
// Falls through as the raw string → API returns 400 validation error.
const UNPARSEABLE_DATE_CSV = [
  "Date,Description,Amount",
  "15-JAN-2025,Groceries,-42.00",
].join("\n");

test.describe("ICICI Bank CSV import — 2-digit year date regression", () => {
  test.skip(!RUN || !DB_URL, "Set E2E_PASSKEY=1 + SUPABASE_DB_URL to run.");

  let userEmail = "";

  test.beforeEach(async ({ page, context }) => {
    userEmail = `e2e-icici-date+${Date.now()}@example.com`;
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

    await page.goto(HARNESS_URL);
    await expect(page.getByRole("heading", { name: COPY.csvWizard.step1Title })).toBeVisible({ timeout: 10_000 });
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

  // ── Happy path 1: unambiguous DD/MM/YY (day > 12) ────────────────────────────

  test("DD/MM/YY date (day > 12, unambiguous) is expanded to YYYY-MM-DD before the API call — import succeeds", async ({
    page,
  }) => {
    // Capture the request body so we can assert the converted occurredOn value.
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

    // Step 1: upload ICICI Bank CSV.
    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "icici-statement.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(ICICI_CSV_DDMMYY),
    });
    await expect(page.getByText(COPY.csvWizard.rowCountInfo.replace("{count}", "2"))).toBeVisible();
    await page.getByRole("button", { name: COPY.csvWizard.next }).click();

    // Step 2: map columns — use split debit/credit mode (ICICI Bank format).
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

    // Verify the API received ISO dates — not raw "16/04/25".
    // Before fix: occurredOn would be "16/04/25" → API rejects with 400.
    // After fix: occurredOn must be "2025-04-16".
    expect(capturedBody).not.toBeNull();
    const dates = capturedBody!.rows.map((r) => r.occurredOn);
    expect(dates).toContain("2025-04-16"); // "16/04/25" expanded DD/MM/YY
    expect(dates).toContain("2025-03-23"); // "23/03/25" expanded DD/MM/YY
    // No raw 2-digit-year string should appear in the payload.
    for (const d of dates) {
      expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  // ── Happy path 2: ambiguous MM/DD/YY (both segments ≤ 12) ────────────────────

  test("MM/DD/YY date (both segments ≤ 12, US-convention fallback) is expanded to YYYY-MM-DD — import succeeds", async ({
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

    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "ambiguous-date.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(AMBIGUOUS_MMDDYY_CSV),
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

    // "07/04/25": both ≤ 12 → MM/DD/YY fallback → 2025-07-04.
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.rows[0].occurredOn).toBe("2025-07-04");
  });

  // ── Failure path: unparseable date → server error (fail-closed guard) ─────────

  test("completely unparseable date format → server returns 400 → wizard shows server-error copy, not network-error copy", async ({
    page,
  }) => {
    // Simulate the server-side 400 a user would see if parseDate() couldn't convert a date.
    // This tests the discriminated error path so network-error copy doesn't incorrectly appear.
    await page.route("**/api/accounts/e2e-test-account/import", (route) => {
      route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"validation"}' });
    });

    await page.getByLabel(COPY.csvWizard.fileLabel).setInputFiles({
      name: "bad-dates.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(UNPARSEABLE_DATE_CSV),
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

    // Server error copy must appear (AC-9 discriminated error path).
    await expect(page.getByText(COPY.csvWizard.errorServer)).toBeVisible({
      timeout: 10_000,
    });
    // Network error copy must NOT appear — error is discriminated from network failure.
    await expect(page.getByText(COPY.csvWizard.errorNetwork)).not.toBeVisible();
    // Retry button replaces the import button (AC-9).
    await expect(page.getByRole("button", { name: COPY.csvWizard.retry })).toBeVisible();
  });
});
