import { type Page, expect } from "@playwright/test";
import { COPY } from "@/app/lib/copy";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Build a RegExp from a COPY template string that may contain {placeholder}
// tokens. Static segments are regex-escaped; replacement values are treated as
// raw regex patterns (so callers can pass ".+" or "\\d+" for wildcards).
export function copyToRegex(template: string, replacements: Record<string, string>): RegExp {
  const parts = template.split(/\{(\w+)\}/);
  const pattern = parts
    .map((part, i) => (i % 2 === 0 ? escapeRegex(part) : (replacements[part] ?? escapeRegex(`{${part}}`))))
    .join("");
  return new RegExp(pattern);
}

// Post-auth now lands on the intent-first front door (WLT-11). Auth flows that
// only need to reach the dashboard click "explore" to pass through (the front
// door is encouraged, not forced — user-first; /dashboard stays un-gated).
export async function passIntentToDashboard(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding\/intent/, { timeout: 15_000 });
  await page.getByRole("button", { name: COPY.intent.explore }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
}

// WLT-20: the dashboard no longer prints "You're signed in." — the signal that
// an AAL2 session reached the authed app is the SHELL itself (the "Main" nav +
// the Dashboard heading the (app) layout wraps every page in).
export async function expectSignedInShell(page: Page): Promise<void> {
  await expect(page.getByRole("navigation", { name: COPY.shell.navLabel })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: COPY.nav.dashboard })).toBeVisible();
}

// WLT-20: Sign out + Security moved into the account menu (Headless UI Menu) at
// the foot of the sidebar/drawer. On the desktop viewport the sidebar control is
// the visible one (the drawer's copy is in a closed Dialog → not in the DOM).
export async function openAccountMenu(page: Page): Promise<void> {
  await page.getByRole("button", { name: COPY.a11y.accountMenu }).click();
}

export async function signOutViaShell(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: COPY.account.signOut }).click();
  await expect(page).toHaveURL(/\/sign-in/, { timeout: 15_000 });
}

export async function gotoSecurityViaShell(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: COPY.account.security }).click();
  await expect(page).toHaveURL(/\/settings\/security/, { timeout: 15_000 });
}
