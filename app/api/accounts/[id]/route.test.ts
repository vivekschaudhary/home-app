// PATCH /api/accounts/[id] — unit tests for nickname + holder_name update.
// regression: true  e2e: false

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "./route";

const { mockGetAal2UserId, mockMaybeSingle, mockUpdate, mockUpdateCall } = vi.hoisted(() => ({
  mockGetAal2UserId: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockUpdate: vi.fn(),
  mockUpdateCall: vi.fn(),
}));

vi.mock("@vc1023/passkey-2fa", () => ({
  getAal2UserId: mockGetAal2UserId,
  createServiceSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          is: () => ({
            maybeSingle: mockMaybeSingle,
          }),
        }),
      }),
      update: (payload: unknown) => {
        mockUpdateCall(payload);
        return {
          eq: () => ({
            eq: mockUpdate,
          }),
        };
      },
    }),
  }),
}));

function makeReq(accountId: string, body: object): Request {
  return new Request(`http://localhost/api/accounts/${accountId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const PARAMS = Promise.resolve({ id: "00000000-0000-0000-0000-000000000001" });
const BAD_ID_PARAMS = Promise.resolve({ id: "not-a-uuid" });

describe("PATCH /api/accounts/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetAal2UserId.mockResolvedValue(null);
    const res = await PATCH(makeReq("00000000-0000-0000-0000-000000000001", {}), { params: PARAMS });
    expect(res.status).toBe(401);
  });

  it("returns 404 for a non-UUID account id", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await PATCH(makeReq("not-a-uuid", {}), { params: BAD_ID_PARAMS });
    expect(res.status).toBe(404);
  });

  it("returns 404 when account not found", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    const res = await PATCH(makeReq("00000000-0000-0000-0000-000000000001", { nickname: "My card" }), { params: PARAMS });
    expect(res.status).toBe(404);
  });

  it("returns 404 when account belongs to another user", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "other-user" }, error: null });
    const res = await PATCH(makeReq("00000000-0000-0000-0000-000000000001", { nickname: "My card" }), { params: PARAMS });
    expect(res.status).toBe(404);
  });

  it("returns 200 and updates nickname and holderName", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "user-1" }, error: null });
    mockUpdate.mockResolvedValue({ error: null });
    const res = await PATCH(
      makeReq("00000000-0000-0000-0000-000000000001", { nickname: "My spending card", holderName: "Jane Smith" }),
      { params: PARAMS },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it("clears nickname when empty string is passed", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "user-1" }, error: null });
    mockUpdate.mockResolvedValue({ error: null });
    const res = await PATCH(
      makeReq("00000000-0000-0000-0000-000000000001", { nickname: "  ", holderName: "" }),
      { params: PARAMS },
    );
    expect(res.status).toBe(200);
  });

  it("returns 500 on DB update error", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "user-1" }, error: null });
    mockUpdate.mockResolvedValue({ error: { message: "db error" } });
    const res = await PATCH(
      makeReq("00000000-0000-0000-0000-000000000001", { nickname: "Test" }),
      { params: PARAMS },
    );
    expect(res.status).toBe(500);
  });

  // regression: PATCH must not nullify fields that are absent from the request body
  it("does not touch holder_name when only nickname is sent", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "user-1" }, error: null });
    mockUpdate.mockResolvedValue({ error: null });
    const res = await PATCH(
      makeReq("00000000-0000-0000-0000-000000000001", { nickname: "New name" }),
      { params: PARAMS },
    );
    expect(res.status).toBe(200);
    expect(mockUpdateCall).toHaveBeenCalledOnce();
    const payload = mockUpdateCall.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toHaveProperty("nickname", "New name");
    expect(payload).not.toHaveProperty("holder_name");
  });

  it("does not touch nickname when only holderName is sent", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockMaybeSingle.mockResolvedValue({ data: { id: "00000000-0000-0000-0000-000000000001", user_id: "user-1" }, error: null });
    mockUpdate.mockResolvedValue({ error: null });
    const res = await PATCH(
      makeReq("00000000-0000-0000-0000-000000000001", { holderName: "Jane Smith" }),
      { params: PARAMS },
    );
    expect(res.status).toBe(200);
    expect(mockUpdateCall).toHaveBeenCalledOnce();
    const payload = mockUpdateCall.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toHaveProperty("holder_name", "Jane Smith");
    expect(payload).not.toHaveProperty("nickname");
  });
});
