---
workflow: fix
step: 2
agent: automation
task: write-e2e-tests
generated: 2026-07-03
---

Done.

**TL;DR** — 1 new E2E spec on disk; typecheck clean; tests skip in standard CI (no real Supabase); require `E2E_PASSKEY=1` to run the full ceremony.

---

## Files created/modified

| File | Change |
|---|---|
| `e2e/passkey-login-regression.spec.ts` | New — 2 gated E2E tests covering both AC items |

---

## Tests written

### AC1 — happy path
`"password + passkey sign-in reaches dashboard, not /sign-in (base64 cookie regression)"`

**Covers regression from commit `7f6eb1e`.**

1. Signs up a fresh user and enrolls a passkey credential.
2. Signs out.
3. Signs back in with email + password → passkey challenge.
4. **Asserts `not.toHaveURL(/\/sign-in/)` — the pre-fix failure** (sid: null → requireAal2() redirect loop).
5. Calls `passIntentToDashboard(page)` + `expectSignedInShell(page)` to confirm the authenticated shell is visible.

### AC1 — failure path
`"protected route redirects to /sign-in after AAL2 cookie is removed (fail-closed guard)"`

**Ensures the fix didn't accidentally widen the gate** — a missing AAL2 marker must still result in a /sign-in redirect (same fail-closed logic the pre-fix state triggered).

1. Signs up a fresh user and enrolls a passkey (establishes a valid AAL2 session).
2. Reads all cookies from the browser context, removes the `wlt_mfa` cookie, and re-applies the rest (simulates an absent/expired/null-sid marker).
3. Navigates to `/dashboard`.
4. **Asserts `toHaveURL(/\/sign-in/)` — guard is still fail-closed**.

### AC2 (middleware `session.user` access)
Not an additional E2E test — the observable browser-side behavior is unchanged (authenticated navigation still works). The fix is fully covered by the unit test `middleware-refresh.test.ts` (assertion: `sessionUserPropAccesses === 0`).

---

## Per-surface vertical test note (`[per-surface-vertical-test]`)

Both tests exercise the REAL auth → passkey-2FA → RLS render vertical on a prod-like build (E2E_PASSKEY requires a real Supabase project, no mocked auth or service-role key). The read path (`requireAal2()` → RLS-gated page render) is traversed on `/dashboard` after sign-in.

---

## Data cleanup

Both tests use `e2e-passkey-reg-*@example.com` and `e2e-passkey-failclosed-*@example.com` email patterns, which match the `e2e-%@example.com` glob in `purge-e2e-users.ts`. Global teardown hard-deletes them from `auth.users` (cascade removes all application rows). No residue.

---

## Pipeline verification

- `pnpm tsc --noEmit` — no output (clean).
- `pnpm exec playwright test e2e/passkey-login-regression.spec.ts --list` — 2 tests listed, no parse errors.
- Tests skip cleanly in environments without `E2E_PASSKEY=1` (identical gate pattern to `passkey-flow.spec.ts`).

---

**Next recommended command:** `/review` — PR #138 is open and the new spec is committed to the branch.
