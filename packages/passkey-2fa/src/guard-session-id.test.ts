// @vitest-environment node
//
// Regression test: currentSessionId() must decode @supabase/ssr v0.5+ cookie encoding.
//
// @supabase/ssr v0.5+ stores the session cookie as:
//   "base64-<base64url(utf8(JSON.stringify(session)))>"
//
// The previous implementation of currentSessionId() (commit 1d4d5d9) read the raw
// cookie value and called JSON.parse() on it. For Supabase SSR v0.5+ cookies this
// always throws (the value is not valid JSON), so currentSessionId() silently returned
// null. As a result:
//   • setAal2Cookie() minted the AAL2 token with sid: null
//   • getAal2UserId() rejected the token immediately (fail-closed: !claims.sid → null)
//   • requireAal2() redirected the user back to /sign-in
//
// The fix: detect the "base64-" prefix and decode the base64url payload before parsing.

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Helpers ──────────────────────────────────────────────────────────────────

const USER_ID = "11111111-1111-1111-1111-111111111111";
const SESSION_ID = "sess-regression-b64";

/** Build the JWT-like access token the middleware test uses. */
function makeAccessToken(sid: string, sub: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ session_id: sid, sub })}.fakesig`;
}

/** Encode a session object as @supabase/ssr v0.5+ would store it in a cookie.
 *  Format: "base64-" + base64url( utf8( JSON.stringify(session) ) )
 *  The "base64url" here means the standard base64url alphabet (A-Z, a-z, 0-9, -, _),
 *  no padding — identical to Buffer.toString("base64url") in Node.js ≥ 18. */
function supabaseCookieValue(session: object): string {
  const json = JSON.stringify(session);
  return "base64-" + Buffer.from(json, "utf-8").toString("base64url");
}

// ── Mocks ────────────────────────────────────────────────────────────────────

const setSpy = vi.fn();
let cookieJar: Array<{ name: string; value: string }> = [];

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    set: setSpy,
    get: vi.fn((name: string) => {
      const c = cookieJar.find((c) => c.name === name);
      return c ? { name: c.name, value: c.value } : undefined;
    }),
    getAll: vi.fn(() => cookieJar),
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

// Project ref "abc123" → cookie prefix "sb-abc123-auth-token"
vi.mock("./env", () => ({
  SUPABASE_URL: () => "https://abc123.supabase.co",
}));

vi.mock("./supabase", () => ({
  createServerSupabase: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    },
  }),
}));

import { signAal2Token, verifyAal2Token, aal2TtlSeconds } from "./aal2";
import { AAL2_COOKIE } from "./aal2-constants";
import { setAal2Cookie, getAal2UserId } from "./guard";

beforeEach(() => {
  setSpy.mockClear();
  cookieJar = [];
});

describe("currentSessionId() — @supabase/ssr v0.5+ base64-encoded cookie", () => {
  it("setAal2Cookie() mints the AAL2 token with the correct session_id (not null) when the Supabase cookie is base64-encoded", async () => {
    const accessToken = makeAccessToken(SESSION_ID, USER_ID);
    cookieJar = [
      {
        name: "sb-abc123-auth-token",
        value: supabaseCookieValue({ access_token: accessToken }),
      },
    ];

    await setAal2Cookie(USER_ID);

    // The AAL2 cookie must have been written
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [cookieName, cookieValue] = setSpy.mock.calls[0] as [string, string];
    expect(cookieName).toBe(AAL2_COOKIE);

    // Verify the minted token carries the real session_id, not null
    const claims = verifyAal2Token(cookieValue, "test-secret");
    expect(claims).not.toBeNull();
    expect(claims!.sid).toBe(SESSION_ID); // this was null before the fix → re-login bug
    expect(claims!.sub).toBe(USER_ID);
  });

  it("getAal2UserId() accepts an AAL2 token bound to a session read from a base64-encoded Supabase cookie", async () => {
    const accessToken = makeAccessToken(SESSION_ID, USER_ID);
    // Valid, unexpired AAL2 token (minted as if the passkey ceremony just succeeded)
    const aal2Token = signAal2Token(USER_ID, SESSION_ID, "test-secret");

    cookieJar = [
      {
        name: "sb-abc123-auth-token",
        value: supabaseCookieValue({ access_token: accessToken }),
      },
      { name: AAL2_COOKIE, value: aal2Token },
    ];

    const userId = await getAal2UserId();

    // Before the fix: getAal2UserId() returned null (sid mismatch: token had real
    // SESSION_ID, but currentSessionId() returned null → fail-closed branch fired)
    expect(userId).toBe(USER_ID);
  });

  it("getAal2UserId() still rejects when the Supabase session cookie is absent (no session)", async () => {
    // Only the AAL2 cookie, no Supabase session cookie at all
    const aal2Token = signAal2Token(USER_ID, SESSION_ID, "test-secret");
    cookieJar = [{ name: AAL2_COOKIE, value: aal2Token }];

    const userId = await getAal2UserId();
    // No session → currentSessionId() returns null → fail-closed
    expect(userId).toBeNull();
  });

  it("still works with plain-JSON cookies (pre-v0.5 format / raw encoding)", async () => {
    // Some deployments may still have old-format cookies without the base64- prefix
    const accessToken = makeAccessToken(SESSION_ID, USER_ID);
    cookieJar = [
      {
        name: "sb-abc123-auth-token",
        value: JSON.stringify({ access_token: accessToken }),
      },
    ];

    await setAal2Cookie(USER_ID);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [, cookieValue] = setSpy.mock.calls[0] as [string, string];
    const claims = verifyAal2Token(cookieValue, "test-secret");
    expect(claims).not.toBeNull();
    expect(claims!.sid).toBe(SESSION_ID);
  });

  it("setAal2Cookie() falls back gracefully (sid: null) when the session cookie is corrupt", async () => {
    cookieJar = [{ name: "sb-abc123-auth-token", value: "this-is-not-valid-json-or-base64" }];

    await setAal2Cookie(USER_ID);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [, cookieValue] = setSpy.mock.calls[0] as [string, string];
    const claims = verifyAal2Token(cookieValue, "test-secret");
    expect(claims).not.toBeNull();
    // Graceful fallback: sid is null (a corrupt/missing session can't be bound)
    expect(claims!.sid).toBeNull();
  });

  it("handles chunked base64-encoded Supabase cookies (split across prefix.0, prefix.1)", async () => {
    const accessToken = makeAccessToken(SESSION_ID, USER_ID);
    const fullValue = supabaseCookieValue({ access_token: accessToken });

    // Split the cookie value into two chunks at an arbitrary position
    const mid = Math.floor(fullValue.length / 2);
    cookieJar = [
      { name: "sb-abc123-auth-token.0", value: fullValue.slice(0, mid) },
      { name: "sb-abc123-auth-token.1", value: fullValue.slice(mid) },
    ];

    await setAal2Cookie(USER_ID);
    const [, cookieValue] = setSpy.mock.calls[0] as [string, string];
    const claims = verifyAal2Token(cookieValue, "test-secret");
    expect(claims).not.toBeNull();
    expect(claims!.sid).toBe(SESSION_ID);
  });
});

describe("currentSessionId() TTL coherence after the fix", () => {
  it("AAL2 cookie maxAge stays the effective TTL in seconds (regression: base64 fix must not break maxAge)", async () => {
    const accessToken = makeAccessToken(SESSION_ID, USER_ID);
    cookieJar = [
      {
        name: "sb-abc123-auth-token",
        value: supabaseCookieValue({ access_token: accessToken }),
      },
    ];

    await setAal2Cookie(USER_ID);
    const [, , opts] = setSpy.mock.calls[0] as [string, string, { maxAge: number; httpOnly: boolean; sameSite: string }];
    expect(opts.maxAge).toBe(aal2TtlSeconds());
    expect(opts.httpOnly).toBe(true);
    expect(opts.sameSite).toBe("strict");
  });
});
