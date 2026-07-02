---
id: WLT-27-5
bet: WLT-27
type: story
status: in_review
priority: P1
created: 2026-06-28
author: PM
design_link: n/a — dropdown picker UI specified in architecture.md; no Figma required for MVP switcher
area_tags: [transactions, budget, dashboard, frontend, multi-currency]
dependencies:
  - WLT-27-1
---

# Region Switcher UI (Per-Currency Spending Surfaces)

## Description

Users with accounts in multiple currencies currently receive nonsense spending totals because the existing spending surfaces mix currencies in a single sum. WLT-27-1 fixed the data layer (SpendingTxn.currency propagation); this story surfaces the result to the user. A `RegionSwitcher` dropdown appears at the top of `/transactions`, `/dashboard`, and `/budget` whenever the user has accounts in more than one currency. Selecting a currency scopes all spending reads on that page to that currency's ledger — transactions, account filter, budget entries, category chart, and recap. Single-currency users see no UI change. Non-USD accounts are gated behind `MULTI_CURRENCY_ACCOUNTS_ENABLED` (AC-3), ensuring existing USD-only users are unaffected.

## Acceptance Criteria

- [x] AC-1: `RegionSwitcher` renders on `/transactions`, `/dashboard`, and `/budget` for users with ≥2 distinct account currencies (`readDistinctCurrencies` returns ≥2 entries). The dropdown lists all distinct currency codes with human-readable labels (e.g. "US Dollar (USD)", "Euro (EUR)"). The active currency is pre-selected.
- [x] AC-2: Each page RSC reads `?currency=` from `searchParams` to determine `activeCurrency`. The `parseCurrency` utility validates the raw value against `/^[A-Z]{3}$/`; any value that fails validation (wrong length, lowercase, empty) falls back to `"USD"` silently.
- [x] AC-3: `MULTI_CURRENCY_ACCOUNTS_ENABLED` environment variable gates the feature. When the flag is absent or `false`, the page passes `currencies=[]` to `RegionSwitcher` (which returns null), `activeCurrency` is always `"USD"`, and all spending reads run without a currency filter. Existing USD-only users are unaffected.
- [x] AC-4: On `/transactions`, `readTransactionsPage` is called with `currency: activeCurrency` when the flag is on. Only transactions in the activeCurrency are returned; the account filter dropdown is also scoped to accounts in that currency.
- [x] AC-5: On `/budget`, `getBudgetView` is called with `activeCurrency`. On `/dashboard`, `readCategorySpendChart` and `getRecap` are called with `activeCurrency`. Spending totals reflect only the selected currency's transactions.
- [x] AC-6: `readDistinctCurrencies` reads `financial_accounts.currency` via the user's authenticated RLS session (not service role). Soft-deleted accounts (`deleted_at IS NOT NULL`) are excluded.
- [x] AC-7: The default ledger (no `?currency=` param) shows only USD transactions and USD accounts on `/transactions`. Switching to EUR via the dropdown updates `?currency=EUR` in the URL and re-renders only EUR transactions and EUR accounts. Switching back to USD restores the USD scope.
- [x] AC-8: Currency labels are human-readable for the 10 supported codes (USD, EUR, GBP, JPY, CAD, AUD, CHF, CNY, INR, MXN). Unsupported codes fall back to the raw ISO code.
- [x] AC-9: Users with exactly one distinct account currency see no `RegionSwitcher` on any page (the component returns `null` when `currencies.length <= 1`). All existing functionality is unaffected.
- [x] AC-10: The `<select>` element has `aria-label="Switch currency view"`. A `sr-only` `<span>` with `aria-live="polite"` announces the active currency to screen readers even when the dropdown is collapsed.
- [x] AC-11: Selecting a new currency in the dropdown calls `router.push` with the new `?currency=<code>` param. All other existing search params (e.g. `?category=`, `?month=`, `?foo=`) are preserved in the resulting URL.
- [x] AC-12: Invalid or malformed `?currency=` values in the URL (e.g. `NOTREAL`, `eur`, empty string) are silently normalized to `"USD"` by `parseCurrency`. The page renders without an error banner or crash.

## Standard Experience Checklist

- [x] **Navigation** — AC-11: switching currency updates the URL without a full page reload (client-side `router.push`). Other filter params (category, month, arbitrary params) survive the currency switch so the user does not lose their drill-down position.
- [x] **States** — AC-1 + AC-3 (switcher visible / hidden), AC-7 (USD default vs. EUR active vs. switchback), AC-9 (single-currency: no switcher), AC-12 (invalid param: USD fallback), AC-6 (soft-deleted account excluded → single-currency result). All state transitions are tested in `e2e/region-switcher.spec.ts`.
- [x] **Feedback** — AC-11: switching currency causes the page RSC to re-render with only the selected-currency rows, providing immediate visual confirmation. AC-10: a `sr-only` live region with `aria-live="polite"` announces the active currency to assistive technologies after each switch. AC-5: budget category rows (drill buttons) update to reflect the selected currency's spending — verified at the rendered-row level in E2E.
- [x] **Accessibility** — AC-10: `aria-label="Switch currency view"` on the `<select>` element; `sr-only` live region for screen-reader active-currency announcement; keyboard-operable via native `<select>` semantics.
- [x] **Edge cases** — AC-12 (invalid/malformed currency param), AC-9 (single-currency, no switcher), AC-3 (flag off, no switcher even for multi-currency users), AC-6 (soft-deleted account: its currency excluded from distinct currencies even if the account record exists), AC-8 (unknown currency code falls back to raw code in label).
- [x] **Cross-surface consistency** — AC-1: switcher renders on all three spending surfaces (/transactions, /dashboard, /budget) with identical dropdown contents. Currency selection state is surfaced via the URL param, so the user can deep-link or share a currency-scoped view.

## Tech notes

Architecture ref: `docs/bets/WLT-27/brief.md` — "Sub-feature C — Multi-Region Account Isolation" section.

Key files created/edited:
- `app/(app)/accounts/RegionSwitcher.tsx` (new) — `RegionSwitcherInner` + `RegionSwitcher` (Suspense wrapper); `handleChange` preserves all existing search params.
- `app/(app)/transactions/page.tsx` — reads `?currency=`, calls `parseCurrency`, passes currency scope to `readTransactionsPage` + `readDistinctCurrencies`.
- `app/(app)/dashboard/page.tsx` — reads `?currency=`, passes activeCurrency to `readCategorySpendChart` + `getRecap`.
- `app/(app)/budget/page.tsx` — reads `?currency=`, passes activeCurrency to `getBudgetView`.
- `app/(app)/accounts/page.tsx` — reads `?currency=` for consistency; passes currencies to RegionSwitcher.
- `app/lib/aggregation-read.ts` — `readDistinctCurrencies(userId)`: RLS-authenticated read of distinct currencies from `financial_accounts`.
- `app/(app)/accounts/RegionSwitcher.test.tsx` — unit tests covering AC-1, AC-3, AC-8 (label fallback), AC-10, AC-11.
- `e2e/region-switcher.spec.ts` — E2E real-path tests covering AC-1, AC-7, AC-9, AC-10, AC-11, AC-12 (see below).

## E2E coverage (WLT-27-5 vertical tests)

Spec: `e2e/region-switcher.spec.ts` — gated on `E2E_PASSKEY=1 + SUPABASE_DB_URL`.

**Per-surface vertical test (`[per-surface-vertical-test]`):** each test authenticates via a real passkey ceremony → reads `financial_accounts` and `transactions` through `createServerSupabase` (the user's RLS session) → RSC renders the filtered rows. No mocked auth, no service-role reads, no dev-server bypass.

**Data-mutating cleanup:** tests create `auth.users` rows with `e2e-region-switcher-*@example.com` emails + cascade-dependent `financial_accounts` and `transactions`. Cleanup is via `globalTeardown` → `purgeE2EUsers()`, which runs `delete from auth.users where email like 'e2e-%@example.com'`. Both `financial_accounts` and `transactions` carry `user_id references auth.users(id) on delete cascade`, so all test rows are removed without per-test teardown queries.

| Test | ACs covered | Happy / Failure |
|---|---|---|
| multi-currency: switcher visible, transactions scoped, URL param set + preserved | AC-1, AC-4, AC-7, AC-10, AC-11 | happy (USD→EUR→USD round-trip) + failure (param preservation after switch) |
| single-currency: no switcher on any surface | AC-1, AC-9 | failure (switcher absent = the failure path for multi-currency AC-1) |
| invalid/malformed currency param defaults to USD | AC-12 | failure (NOTREAL, lowercase eur, bare URL) |
| budget spending rows re-scope on currency switch (GROCERIES for USD, TRAVEL for EUR) | AC-5 | happy (USD→EUR switch changes rendered category rows) + failure (EUR absent in USD view, USD absent in EUR view) |
| soft-deleted account currency excluded: switcher absent despite multi-account user | AC-6 | failure (switcher absent = soft-delete exclusion working; switching path bypassed) |

**DRI Decisions:**

- **[2026-06-30] [Automation] Framework runtime contract — RSC + Suspense boundary:** `RegionSwitcher` wraps `RegionSwitcherInner` in `<Suspense fallback={null}>` because `useSearchParams()` requires a Suspense boundary when the page is `force-dynamic` to avoid hydration mismatches. The E2E tests confirm the component renders correctly after the boundary resolves (the `<select>` is visible and interactive). Verified on local dev server with `MULTI_CURRENCY_ACCOUNTS_ENABLED=true`; CI runs with `E2E_BASE_URL` pointing to a Vercel preview build (the full `force-dynamic` + Suspense contract) per `playwright.config.ts`.

- **[2026-06-30] [Automation] Cleanup — CASCADE vs. per-test hard-delete:** `transactions` and `financial_accounts` rows created by the region-switcher tests are covered by `on delete cascade` from `auth.users`. The `purgeE2EUsers()` global teardown deletes matching `auth.users` rows, which cascades to their financial data. This is the established project pattern (same as `transactions.spec.ts`, `budget.spec.ts`). No per-test `finally` teardown query is required because the cascade is structural. Verified in `supabase/migrations/0003_aggregation.sql` — both `financial_accounts` and `transactions` declare `user_id references auth.users (id) on delete cascade`.

- **[2026-06-30] [Automation] prod-equivalent runtime note:** tests run against `http://localhost:3000` (dev server) when `E2E_BASE_URL` is unset. `MULTI_CURRENCY_ACCOUNTS_ENABLED=true` is set in the `playwright.config.ts` `webServer.env`. When CI sets `E2E_BASE_URL` to a Vercel preview, tests run against the real production build with the flag value from Vercel env vars. The dev-server run exercises the RSC + RLS + render path correctly; the Vercel preview run also verifies the flag is configured in the deployment environment.

- **[2026-07-02] [Automation] AC-5 budget vertical — drill button as the row-level assertion:** The AC-5 budget data-scoping test asserts on the BudgetClient's drill button aria-label (`"Show the transactions in {category} this month ({amount})"`, from `COPY.budgetDrillA11y.openItems`) rather than raw text nodes. The drill button is rendered only when `actualThisMonth > 0`, so its presence/absence directly proves that the currency-scoped `getBudgetView` call returned the correct rows — not just that the URL param was set. Using distinct categories per currency (GROCERIES for USD, TRAVEL for EUR) eliminates ambiguity: neither category appears in the other currency's ledger, so `toHaveCount(0)` is a hard assertion, not a "might be zero" check.

- **[2026-07-02] [Automation] AC-6 soft-delete — seeding via direct SQL `deleted_at = now()`:** The soft-delete exclusion test seeds the EUR account with `deleted_at = now()` directly via the `SUPABASE_DB_URL` service connection, bypassing the app's account-deletion flow. This is intentional: we're testing `readDistinctCurrencies`'s DB-level filter (`is("deleted_at", null)`), not the deletion flow itself. The soft-deleted EUR account remains in `financial_accounts` with `deleted_at` set; `readDistinctCurrencies` must return `["USD"]` only, keeping `currencies.length ≤ 1` so the switcher stays hidden. Cleanup is via the existing `purgeE2EUsers()` → `delete from auth.users` cascade, same as all other region-switcher tests.

## Dispute log

### [2026-07-02] Reviewer BLOCKER — CsvImportWizard unreachable

**Reviewer finding:** `POST /api/accounts/[id]/import` (WLT-27-3) is present in the diff but `CsvImportWizard` (WLT-27-4) does not exist, making the import endpoint unreachable by users.

**Engineer dispute:** WLT-27-4 is an explicitly scoped separate story in the WLT-27 brief (`docs/bets/WLT-27/brief.md`, stories table row WLT-27-4: `depends_on: [WLT-27-3]`). The WLT-27-3 story doc and the route comment both document that the wizard UI is deferred to WLT-27-4. WLT-27-5 (this PR) has no dependency on WLT-27-4 — they are independent parallel tracks. The import route is AAL2-gated and safe to ship ahead of its UI.

**Status:** Disputed — pending PM arbitration via `pm.arbitrate-dispute`. Full reasoning in PR #132 `## Dispute` section.

## PRs

_To be filled by Engineer after merge._
