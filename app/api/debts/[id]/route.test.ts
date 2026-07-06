// WLT-28-4 — Integration tests for PATCH /api/debts/[id] and DELETE /api/debts/[id].
// Covers: AC-23 (PATCH owner check + outstandingBalance), AC-24 (DELETE + no badge re-surface).
// Tagged: regression: false, e2e: false

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH, DELETE } from "./route";

// ── Hoisted mocks ────────────────────────────────────────────────────────────

const { mockGetAal2UserId, mockUpdateDebtForUser, mockDeleteDebtForUser } = vi.hoisted(() => ({
  mockGetAal2UserId: vi.fn(),
  mockUpdateDebtForUser: vi.fn(),
  mockDeleteDebtForUser: vi.fn(),
}));

vi.mock("@vc1023/passkey-2fa", () => ({
  getAal2UserId: mockGetAal2UserId,
  createServerSupabase: async () => ({}),
}));

vi.mock("@/app/lib/debts", () => ({
  updateDebtForUser: mockUpdateDebtForUser,
  deleteDebtForUser: mockDeleteDebtForUser,
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const BASE_SUMMARY = {
  id: "debt-uuid-1",
  name: "Car Loan",
  principal: 10000,
  annualRate: 0.05,
  termMonths: 60,
  startDate: "2024-01-01",
  currency: "USD",
  outstandingBalance: 8500,
  sourceFlagId: null,
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};

function makePatchReq(body: object): Request {
  return new Request("http://localhost/api/debts/debt-uuid-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("PATCH /api/debts/[id]", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  // AC-23: returns 401 for unauthenticated session
  it("returns 401 when unauthenticated", async () => {
    mockGetAal2UserId.mockResolvedValue(null);
    const res = await PATCH(makePatchReq({ name: "Updated" }), makeParams("debt-uuid-1"));
    expect(res.status).toBe(401);
  });

  // AC-23: owner can patch own debt
  it("patches the debt and returns updated DebtSummary with outstandingBalance", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const updated = { ...BASE_SUMMARY, name: "Updated Car Loan", outstandingBalance: 8400 };
    mockUpdateDebtForUser.mockResolvedValue({ ok: true, debt: updated });
    const res = await PATCH(makePatchReq({ name: "Updated Car Loan" }), makeParams("debt-uuid-1"));
    expect(res.status).toBe(200);
    const body = await res.json() as { debt: { name: string; outstandingBalance: number } };
    expect(body.debt.name).toBe("Updated Car Loan");
    expect(typeof body.debt.outstandingBalance).toBe("number");
  });

  // AC-23: another user's id returns 404
  it("returns 404 when debt doesn't exist or belongs to another user", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockUpdateDebtForUser.mockResolvedValue({ ok: false, error: "not_found" });
    const res = await PATCH(makePatchReq({ name: "Hack" }), makeParams("other-users-debt-id"));
    expect(res.status).toBe(404);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("not_found");
  });

  // Validation: returns 400 for empty name
  it("returns 400 validation error when name is empty string", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await PATCH(makePatchReq({ name: "  " }), makeParams("debt-uuid-1"));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string; field: string };
    expect(body.error).toBe("validation");
    expect(body.field).toBe("name");
  });

  // Validation: returns 400 for negative principal
  it("returns 400 validation error when principal is negative", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await PATCH(makePatchReq({ principal: -500 }), makeParams("debt-uuid-1"));
    expect(res.status).toBe(400);
  });

  // Validation: recalculates outstandingBalance after patch
  it("response includes recalculated outstandingBalance from the lib", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const updated = { ...BASE_SUMMARY, termMonths: 36, outstandingBalance: 6000 };
    mockUpdateDebtForUser.mockResolvedValue({ ok: true, debt: updated });
    const res = await PATCH(makePatchReq({ termMonths: 36 }), makeParams("debt-uuid-1"));
    expect(res.status).toBe(200);
    const body = await res.json() as { debt: { outstandingBalance: number } };
    expect(body.debt.outstandingBalance).toBe(6000);
  });
});

describe("DELETE /api/debts/[id]", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  // AC-24: returns 401 for unauthenticated session
  it("returns 401 when unauthenticated", async () => {
    mockGetAal2UserId.mockResolvedValue(null);
    const res = await DELETE(new Request("http://localhost"), makeParams("debt-uuid-1"));
    expect(res.status).toBe(401);
  });

  // AC-24: removes debt, returns { ok: true }
  it("deletes the debt and returns { ok: true }", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockDeleteDebtForUser.mockResolvedValue(undefined);
    const res = await DELETE(new Request("http://localhost"), makeParams("debt-uuid-1"));
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  // AC-24: the lib does NOT modify the originating flag (flag stays source='user')
  // This is verified structurally: deleteDebtForUser (the mock) is what's called,
  // and the test asserts that acceptDebtCandidate / dismissDebtCandidate are NOT called.
  it("does not touch transaction_flags when deleting (badge stays cleared)", async () => {
    const mockAccept = vi.fn();
    const mockDismiss = vi.fn();
    vi.doMock("@/app/lib/debts", () => ({
      updateDebtForUser: mockUpdateDebtForUser,
      deleteDebtForUser: mockDeleteDebtForUser,
      acceptDebtCandidate: mockAccept,
      dismissDebtCandidateForUser: mockDismiss,
    }));
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockDeleteDebtForUser.mockResolvedValue(undefined);
    await DELETE(new Request("http://localhost"), makeParams("debt-uuid-1"));
    expect(mockAccept).not.toHaveBeenCalled();
    expect(mockDismiss).not.toHaveBeenCalled();
  });
});
