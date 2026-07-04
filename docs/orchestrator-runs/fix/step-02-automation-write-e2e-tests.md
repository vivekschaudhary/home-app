---
workflow: fix
step: 2
agent: automation
task: write-e2e-tests
generated: 2026-07-03
---

Done.

**TL;DR** — 2 new E2E spec files on disk (6 gated tests total); typecheck clean; tests skip in standard CI (no real Supabase); require `E2E_PASSKEY=1 + SUPABASE_DB_URL` to run the full ceremony.

---

## Files created/modified

| File | Change |
|---|---|
| `e2e/icici-bank-csv-date-regression.spec.ts` | New — 3 gated E2E tests for 2-digit-year date parsing (DD/MM/YY, commit 06443ab) |
| `e2e/hdfc-bank-csv-date-regression.spec.ts` | New — 3 gated E2E tests for 4-digit-year DD/MM/YYYY INR date parsing (commit 34a6634) |

_(Tests for INR currency symbol + stale-state bugs were written inline in commit 577ada9 as `e2e/inr-currency-display.spec.ts`.)_

---

## Tests written

### `e2e/icici-bank-csv-date-regression.spec.ts` — 2-digit year (DD/MM/YY)

#### AC1 — happy path: DD/MM/YY unambiguous (day > 12)
`"DD/MM/YY date (day > 12, unambiguous) is expanded to YYYY-MM-DD before the API call — import succeeds"`

1. Signs up a fresh user and enrolls a passkey (AAL2 gate).
2. Uploads an ICICI Bank-style CSV with `"16/04/25"` and `"23/03/25"` dates (split debit/credit mode).
3. Maps columns through the 4-step wizard.
4. Intercepts the `/api/accounts/e2e-test-account/import` POST and captures the request body.
5. **Asserts every `occurredOn` matches `/^\d{4}-\d{2}-\d{2}$/`** — the pre-fix failure was raw `"16/04/25"` reaching the API and getting a 400.
6. Asserts `"2025-04-16"` and `"2025-03-23"` appear in the payload.
7. Asserts import succeeds with the success summary banner.

#### AC1 — happy path: MM/DD/YY ambiguous (both segments ≤ 12)
`"MM/DD/YY date (both segments ≤ 12, US-convention fallback) is expanded to YYYY-MM-DD — import succeeds"`

1. Uploads a CSV with `"07/04/25"` (ambiguous — both segments ≤ 12).
2. Asserts `occurredOn` equals `"2025-07-04"` (MM/DD/YY fallback).

#### AC1 — failure path: unparseable date → discriminated server error
`"completely unparseable date format → server returns 400 → wizard shows server-error copy, not network-error copy"`

1. Uploads a CSV with `"15-JAN-2025"` (not matched by any parseDate() pattern).
2. Intercepts the import route and returns 400.
3. **Asserts `"Something went wrong on our end — please try again."` appears** (server-error copy).
4. **Asserts `"Upload failed — please try again."` does NOT appear** (AC-9 discriminated).
5. Asserts the "Try again" retry button appears.

---

### `e2e/hdfc-bank-csv-date-regression.spec.ts` — 4-digit-year DD/MM/YYYY for INR accounts

#### Happy path 1: ambiguous DD/MM/YYYY (both ≤ 12) on INR account
`"ambiguous DD/MM/YYYY (both segments ≤ 12) on INR account is parsed day-first → correct ISO date"`

1. Uses harness URL with `currency=INR` so the wizard receives `accountCurrency="INR"`.
2. Uploads HDFC Bank-style CSV with `"10/03/2026"` (March 10) and `"05/07/2026"` (July 5).
3. Intercepts the import POST; asserts `"2026-03-10"` and `"2026-07-05"` in the payload.
4. **Regression guard: asserts `"2026-10-03"` does NOT appear** (the pre-fix wrong answer — October 3).

#### Happy path 2: unambiguous DD/MM/YYYY (first segment > 12) on INR account
`"unambiguous DD/MM/YYYY (first segment > 12) on INR account is resolved correctly regardless of currency"`

1. Uploads CSV with `"15/07/2026"` (first segment 15 > 12, unambiguous DD/MM).
2. Asserts `occurredOn` equals `"2026-07-15"`.

#### Currency contrast: same ambiguous date on USD account → MM/DD/YYYY
`"same ambiguous DD/MM/YYYY date on USD account is still treated as MM/DD/YYYY (currency-aware branching)"`

1. Uses harness URL with `currency=USD`.
2. Uploads CSV with `"10/03/2026"`.
3. Asserts `occurredOn` equals `"2026-10-03"` (October 3 — US convention, unchanged).
4. **Validates the INR fix is currency-aware and does not affect USD accounts.**

---

## Per-surface vertical test note (`[per-surface-vertical-test]`)

All six tests exercise the REAL auth → passkey AAL2 → `requireAal2()` → RSC harness page vertical on a prod-like build (E2E_PASSKEY requires a real Supabase project). The import POST is intercepted by `page.route()` because the harness uses a synthetic account ID (`e2e-test-account`) that doesn't exist in the DB; the real route handler (WLT-27-3) was validated by the apple-card-flow E2E suite. The auth→AAL2→RSC path is the gating vertical exercised in `beforeEach`.

---

## Data cleanup

All tests use `e2e-icici-date+<timestamp>@example.com` or `e2e-hdfc-date+<timestamp>@example.com` email patterns, which match the `e2e-%@example.com` glob in `purge-e2e-users.ts`. `afterEach` hard-deletes them from `auth.users` (cascade removes all application rows). No residue.

---

## Pipeline verification

- `pnpm tsc --noEmit` — no output (clean).
- `pnpm exec playwright test e2e/icici-bank-csv-date-regression.spec.ts --list` — 3 tests listed, no parse errors.
- `pnpm exec playwright test e2e/hdfc-bank-csv-date-regression.spec.ts --list` — 3 tests listed, no parse errors.
- Tests skip cleanly in environments without `E2E_PASSKEY=1` (identical gate pattern to `csv-import-wizard.spec.ts`).

---

**Next recommended command:** `/review` — PR is open and all specs are committed to the branch.
