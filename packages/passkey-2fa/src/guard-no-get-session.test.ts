// Regression test for the Vercel warning:
//   "Using the user object as returned from supabase.auth.getSession() could be
//   insecure! Use supabase.auth.getUser() instead."
//
// This warning is emitted by @supabase/ssr whenever getSession() is called on a
// createServerClient() instance in a route-handler context.  The warning appeared
// in Vercel logs during CSV import (POST /api/accounts/[id]/import) because
// currentSessionId() in guard.ts called supabase.auth.getSession() purely to
// read the session_id claim from the access token JWT.
//
// Fix: read the session cookie directly instead of going through getSession().
// The JWT is Supabase-signed so the claim is trustworthy; user identity is
// separately verified via getUser() / getSessionUser().

import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionSpy = vi.fn(async () => ({ data: { session: null }, error: null }));
const getUserSpy = vi.fn(async () => ({ data: { user: null }, error: null }));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    set: vi.fn(),
    get: vi.fn(() => undefined),
    getAll: vi.fn(() => []),
    delete: vi.fn(),
  })),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
}));

vi.mock("./config", () => ({
  mfaSecret: () => "test-secret",
}));

vi.mock("./supabase", () => ({
  createServerSupabase: vi.fn(async () => ({
    auth: { getSession: getSessionSpy, getUser: getUserSpy },
  })),
}));

vi.mock("./env", () => ({
  SUPABASE_URL: () => "https://abc123test.supabase.co",
  SUPABASE_ANON_KEY: () => "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: () => "service-key",
}));

import { getAal2UserId, setAal2Cookie } from "./guard";

beforeEach(() => {
  getSessionSpy.mockClear();
  getUserSpy.mockClear();
});

describe("guard — getSession() must never be called from route-handler context", () => {
  it("setAal2Cookie() does not call supabase.auth.getSession()", async () => {
    await setAal2Cookie("11111111-1111-1111-1111-111111111111");
    expect(getSessionSpy).not.toHaveBeenCalled();
  });

  it("getAal2UserId() does not call supabase.auth.getSession()", async () => {
    await getAal2UserId();
    expect(getSessionSpy).not.toHaveBeenCalled();
  });
});
