import { createClient } from "@supabase/supabase-js";
import { expect, test, type CDPSession } from "@playwright/test";
import { expectSignedInShell, passIntentToDashboard, signOutViaShell } from "./helpers";
import { COPY } from "../app/lib/copy";

const RUN =
  process.env.E2E_PASSKEY === "1" &&
  !!process.env.NEXT_PUBLIC_SUPABASE_URL &&
  !!process.env.SUPABASE_SERVICE_ROLE_KEY;

function createAdminSupabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("forgot password recovery (WLT-14)", () => {
  test.skip(!RUN, "Set E2E_PASSKEY=1 + NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY to run.");

  test("generate recovery link -> reset password -> sign in with new password + passkey", async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(120_000);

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

    const email = `e2e-reset+${Date.now()}@example.com`;
    const oldPassword = "correct horse battery staple";
    const newPassword = "correct horse battery staple again";

    await page.goto("/sign-up");
    await page.getByLabel(COPY.signup.emailLabel).fill(email);
    await page.getByLabel(COPY.signup.passwordLabel).fill(oldPassword);
    await page.getByRole("button", { name: COPY.signup.cta }).click();
    await page.getByRole("button", { name: COPY.mfaEnroll.cta }).click();
    await passIntentToDashboard(page);
    await expectSignedInShell(page);

    await signOutViaShell(page);

    const admin = createAdminSupabase();
    const { data, error } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: `${baseURL ?? "http://localhost:3000"}/reset` },
    });
    expect(error).toBeNull();
    const actionLink = data?.properties?.action_link;
    expect(actionLink).toBeTruthy();

    await page.goto(actionLink!);
    await expect(page).toHaveURL(/\/reset/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: COPY.reset.title })).toBeVisible();

    await page.getByLabel(COPY.reset.passwordLabel).fill(newPassword);
    await page.getByRole("button", { name: COPY.reset.submit }).click();
    await expect(page.getByRole("heading", { name: COPY.reset.doneTitle })).toBeVisible();
    await expect(page.getByText(/still use your passkey/)).toBeVisible();

    await page.getByRole("link", { name: COPY.reset.doneCta }).click();
    await expect(page).toHaveURL(/\/sign-in/);

    await page.getByLabel(COPY.signup.emailLabel).fill(email);
    await page.getByLabel(COPY.signup.passwordLabel).fill(oldPassword);
    await page.getByRole("button", { name: COPY.signin.cta }).click();
    await expect(
      page.getByText(COPY.errors.invalidCredentials),
    ).toBeVisible();

    await page.getByLabel(COPY.signup.passwordLabel).fill(newPassword);
    await page.getByRole("button", { name: COPY.signin.cta }).click();
    await expect(page.getByRole("heading", { name: COPY.mfaChallenge.title })).toBeVisible();

    await passIntentToDashboard(page);
    await expectSignedInShell(page);
  });
});
