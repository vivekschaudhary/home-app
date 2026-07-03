// Regression tests for PR #138 — two passkey-2FA fixes.
//
// FIX 1 (commit 7f6eb1e) — @supabase/ssr v0.5+ base64-encoded cookie
// ────────────────────────────────────────────────────────────────────
// @supabase/ssr v0.5+ stores the session cookie as "base64-<base64url(json)>".
// currentSessionId() called JSON.parse() on the raw value, which throws for the
// new encoding. The catch returned null, so setAal2Cookie() minted the AAL2
// token with sid: null.  getAal2UserId()'s fail-closed guard then rejected the
// token and requireAal2() redirected back to /sign-in — even after a correct
// password + passkey login.
//
//   observed: user lands on /sign-in after correct password + passkey
//   expected: user reaches /onboarding/intent
//   delta:    AAL2 token sid field was null (base64 decode never ran)
//
// FIX 2 (commit e673913) — middleware must not touch session.user
// ────────────────────────────────────────────────────────────────
// @supabase/auth-js wraps session.user in an insecureUserWarningProxy on the
// server that emits console.warn on every string-property read.  The middleware
// was reading user.id from session.user; the fix derives userId from the JWT
// access-token `sub` claim instead.  The observable browser-side behavior is
// unchanged (authenticated navigation still works); the fix is verified in the
// unit test middleware-refresh.test.ts (sessionUserPropAccesses === 0).
//
// Gated: needs E2E_PASSKEY=1 + a real Supabase project (email-confirmation off)
// because it creates real users and runs actual WebAuthn ceremonies.

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectSignedInShell, passIntentToDashboard, signOutViaShell } from "./helpers";
import { COPY } from "@/app/lib/copy";

const RUN = process.env.E2E_PASSKEY === "1";
const PASSWORD = "correct horse battery staple";
const AAL2_COOKIE = "wlt_mfa";

async function attachVirtualAuthenticator(context: BrowserContext, page: Page): Promise<void> {
  const client = await context.newCDPSession(page);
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

async function signUpWithPasskey(page: Page, email: string): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel(COPY.signup.emailLabel).fill(email);
  await page.getByLabel(COPY.signup.passwordLabel).fill(PASSWORD);
  await page.getByRole("button", { name: COPY.signup.cta }).click();
  await expect(
    page.getByRole("heading", { name: COPY.mfaEnroll.title }),
  ).toBeVisible();
  await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
  await passIntentToDashboard(page);
  await expectSignedInShell(page);
}

test.describe("passkey login regression — PR #138", () => {
  test.skip(!RUN, "Set E2E_PASSKEY=1 + a real Supabase project (email-confirmation off) to run.");

  // ── AC1 happy path ──────────────────────────────────────────────────────────
  // Regression: after password + passkey, the user MUST reach /onboarding/intent
  // — not bounce back to /sign-in.  Pre-fix: currentSessionId() returned null
  // (base64 cookie threw in JSON.parse) → AAL2 token minted with sid: null →
  // requireAal2() redirected to /sign-in on every protected page load.
  test(
    "password + passkey sign-in reaches dashboard, not /sign-in (base64 cookie regression)",
    async ({ page, context }) => {
      await attachVirtualAuthenticator(context, page);

      const email = `e2e-passkey-reg-${Date.now()}@example.com`;

      // Establish an account with a passkey credential.
      await signUpWithPasskey(page, email);
      await signOutViaShell(page);

      // Sign in — the app issues an automatic passkey challenge after password.
      await page.getByLabel(COPY.signup.emailLabel).fill(email);
      await page.getByLabel(COPY.signup.passwordLabel).fill(PASSWORD);
      await page.getByRole("button", { name: COPY.signin.cta }).click();

      // Pre-fix: lands back on /sign-in because sid was null in the AAL2 token.
      // Post-fix: must NOT land on /sign-in; reaches /onboarding/intent instead.
      await expect(page).not.toHaveURL(/\/sign-in/, { timeout: 15_000 });
      await passIntentToDashboard(page);
      await expectSignedInShell(page);
    },
  );

  // ── AC1 failure path ────────────────────────────────────────────────────────
  // Fail-closed regression: the fix must NOT accidentally widen the gate.
  // Removing the AAL2 marker cookie must still cause a redirect to /sign-in —
  // i.e., the guard still rejects sessions whose marker is missing (or whose
  // sid was null, as in the pre-fix state).
  test(
    "protected route redirects to /sign-in after AAL2 cookie is removed (fail-closed guard)",
    async ({ page, context }) => {
      await attachVirtualAuthenticator(context, page);

      const email = `e2e-passkey-failclosed-${Date.now()}@example.com`;

      // Establish a fully authenticated AAL2 session.
      await signUpWithPasskey(page, email);
      await expectSignedInShell(page);

      // Remove only the AAL2 marker cookie — simulates the pre-fix state where
      // the guard received a null sid and rejected the token.
      const all = await context.cookies();
      await context.clearCookies();
      await context.addCookies(all.filter((c) => c.name !== AAL2_COOKIE));

      // Without the AAL2 marker, any protected route must bounce to /sign-in.
      await page.goto("/dashboard");
      await expect(page).toHaveURL(/\/sign-in/, { timeout: 15_000 });
    },
  );
});
