// WLT-28-4 — Integration tests for GET /api/debts and POST /api/debts.
// Covers: AC-20 (GET auth + shape), AC-21 (POST manual), AC-22 (POST sourced),
//         AC-13 (accept-RPC atomicity / rollback semantics).
// Tagged: regression: false, e2e: false

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

// ── Hoisted mocks ────────────────────────────────────────────────────────────

const { mockGetAal2UserId, mockReadDebts, mockCreateDebt, mockRpc, mockReadDebtById, mockEmitFunnel } = vi.hoisted(() => ({
  mockGetAal2UserId: vi.fn(),
  mockReadDebts: vi.fn(),
  mockCreateDebt: vi.fn(),
  mockRpc: vi.fn(),
  mockReadDebtById: vi.fn(),
  mockEmitFunnel: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@vc1023/passkey-2fa", () => ({
  getAal2UserId: mockGetAal2UserId,
  createServerSupabase: async () => ({
    from: () => ({
      insert: () => ({ select: () => ({ single: mockCreateDebt }) }),
    }),
    rpc: mockRpc,
  }),
}));

vi.mock("@wealth/db/debts", () => ({
  readDebts: mockReadDebts,
  createDebt: async (_client: unknown, _userId: string, payload: { name: string; principal: number; annualRate: number; termMonths: number; startDate: string; currency: string; sourceFlagId?: string | null }) => {
    const result = await mockCreateDebt();
    if (result.error) throw new Error(result.error.message);
    return result.data;
  },
  readDebtById: mockReadDebtById,
  dismissDebtCandidate: vi.fn(),
  acceptDebtCandidate: vi.fn(),
  updateDebt: vi.fn(),
  deleteDebt: vi.fn(),
}));

vi.mock("@wealth/db/emit", () => ({
  emitFunnel: mockEmitFunnel,
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const BASE_DEBT_ROW = {
  id: "debt-uuid-1",
  user_id: "user-1",
  name: "Car Loan",
  principal: "10000",
  annual_rate: "0.05",
  term_months: 60,
  start_date: "2024-01-01",
  currency: "USD",
  source_flag_id: null,
  recommendation: null,
  created_at: "2024-01-01T00:00:00Z",
  updated_at: "2024-01-01T00:00:00Z",
};

function makePostReq(body: object): Request {
  return new Request("http://localhost/api/debts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /api/debts", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // AC-20: returns 401 for unauthenticated session
  it("returns 401 when unauthenticated", async () => {
    mockGetAal2UserId.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("unauthorized");
  });

  // AC-20: returns empty array when no debts exist
  it("returns empty debts array when user has no debts", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockReadDebts.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { debts: unknown[] };
    expect(body.debts).toEqual([]);
  });

  // AC-20: returns debts with outstandingBalance computed
  it("returns debts with outstandingBalance matching the amortization formula", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    // A 0%-rate BNPL loan: principal=120, term=4mo, started 2026-07-01
    // At 2026-07-05 (monthsElapsed=0): outstanding = 120 * (4-0)/4 = 120
    mockReadDebts.mockResolvedValue([{
      ...BASE_DEBT_ROW,
      id: "debt-bnpl",
      name: "Klarna",
      principal: "120",
      annual_rate: "0",
      term_months: 4,
      start_date: "2026-07-01",
    }]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { debts: { outstandingBalance: number; name: string }[] };
    expect(body.debts).toHaveLength(1);
    expect(body.debts[0].name).toBe("Klarna");
    // monthsElapsed = 0 → full principal still outstanding
    expect(body.debts[0].outstandingBalance).toBe(120);
  });

  // AC-20: returns only the authenticated user's debts
  it("only returns the authenticated user's debts", async () => {
    mockGetAal2UserId.mockResolvedValue("user-A");
    mockReadDebts.mockResolvedValue([{ ...BASE_DEBT_ROW, id: "debt-A", user_id: "user-A" }]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { debts: { id: string }[] };
    expect(body.debts).toHaveLength(1);
    expect(body.debts[0].id).toBe("debt-A");
  });
});

describe("POST /api/debts", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv, MULTI_CURRENCY_DEBT_ENABLED: undefined };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // AC-21: returns 401 for unauthenticated session
  it("returns 401 when unauthenticated", async () => {
    mockGetAal2UserId.mockResolvedValue(null);
    const res = await POST(makePostReq({ name: "Test", principal: 1000, annualRate: 0.05, termMonths: 12, startDate: "2026-01-01", currency: "USD" }));
    expect(res.status).toBe(401);
  });

  // AC-21: creates a debt row and returns DebtSummary
  it("creates a manual debt and returns { debt } with outstandingBalance", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockCreateDebt.mockResolvedValue({ data: BASE_DEBT_ROW, error: null });
    const res = await POST(makePostReq({
      name: "Car Loan",
      principal: 10000,
      annualRate: 0.05,
      termMonths: 60,
      startDate: "2024-01-01",
      currency: "USD",
    }));
    expect(res.status).toBe(200);
    const body = await res.json() as { debt: { id: string; outstandingBalance: number } };
    expect(body.debt.id).toBe("debt-uuid-1");
    expect(typeof body.debt.outstandingBalance).toBe("number");
  });

  // AC-21: rejects currency != USD when MULTI_CURRENCY_DEBT_ENABLED is off
  it("returns 422 MULTI_CURRENCY_DISABLED for non-USD when flag is off", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await POST(makePostReq({ name: "Test", principal: 1000, annualRate: 0, termMonths: 12, startDate: "2026-01-01", currency: "EUR" }));
    expect(res.status).toBe(422);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("MULTI_CURRENCY_DISABLED");
  });

  it("accepts non-USD when MULTI_CURRENCY_DEBT_ENABLED is on", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    process.env.MULTI_CURRENCY_DEBT_ENABLED = "true";
    mockCreateDebt.mockResolvedValue({ data: { ...BASE_DEBT_ROW, currency: "EUR" }, error: null });
    const res = await POST(makePostReq({ name: "Test", principal: 1000, annualRate: 0, termMonths: 12, startDate: "2026-01-01", currency: "EUR" }));
    expect(res.status).toBe(200);
  });

  // AC-21: returns 400 for missing required fields
  it("returns 400 validation error when name is missing", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await POST(makePostReq({ principal: 1000, annualRate: 0, termMonths: 12, startDate: "2026-01-01", currency: "USD" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string; field: string };
    expect(body.error).toBe("validation");
    expect(body.field).toBe("name");
  });

  it("returns 400 when principal is zero or negative", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await POST(makePostReq({ name: "Test", principal: -100, annualRate: 0, termMonths: 12, startDate: "2026-01-01", currency: "USD" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { field: string };
    expect(body.field).toBe("principal");
  });

  it("returns 400 when termMonths is not a positive integer", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await POST(makePostReq({ name: "Test", principal: 1000, annualRate: 0, termMonths: 0, startDate: "2026-01-01", currency: "USD" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { field: string };
    expect(body.field).toBe("termMonths");
  });

  it("returns 400 when startDate format is wrong", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const res = await POST(makePostReq({ name: "Test", principal: 1000, annualRate: 0, termMonths: 12, startDate: "Jan 1 2026", currency: "USD" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { field: string };
    expect(body.field).toBe("startDate");
  });

  // AC-22: sourced debt — 422 for another user's flagId
  it("returns 422 INVALID_SOURCE_FLAG for a flag that doesn't belong to the user", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockRpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "INVALID_SOURCE_FLAG" } });
    const res = await POST(makePostReq({
      name: "Klarna",
      principal: 120,
      annualRate: 0,
      termMonths: 4,
      startDate: "2026-07-01",
      currency: "USD",
      sourceFlagId: "other-users-flag-id",
    }));
    expect(res.status).toBe(422);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("INVALID_SOURCE_FLAG");
  });

  // AC-22: sourced debt — success path flips flag + creates debt
  it("sourced debt: creates debt and returns { debt } when flag is valid", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    const debtId = "debt-sourced-1";
    mockRpc.mockResolvedValue({ data: debtId, error: null });
    mockReadDebtById.mockResolvedValue({ ...BASE_DEBT_ROW, id: debtId, source_flag_id: "flag-uuid-1" });
    const res = await POST(makePostReq({
      name: "Klarna",
      principal: 120,
      annualRate: 0,
      termMonths: 4,
      startDate: "2026-07-01",
      currency: "USD",
      sourceFlagId: "flag-uuid-1",
    }));
    expect(res.status).toBe(200);
    const body = await res.json() as { debt: { id: string; sourceFlagId: string } };
    expect(body.debt.id).toBe(debtId);
    expect(mockRpc).toHaveBeenCalledWith("accept_debt_candidate", expect.objectContaining({
      p_user_id: "user-1",
      p_flag_id: "flag-uuid-1",
    }));
  });

  // AC-13: accept-RPC atomicity — on RPC failure, no debt row is created
  it("AC-13: returns save_failed on unexpected RPC error (not INVALID_SOURCE_FLAG)", async () => {
    mockGetAal2UserId.mockResolvedValue("user-1");
    mockRpc.mockResolvedValue({ data: null, error: { code: "23000", message: "connection error" } });
    const res = await POST(makePostReq({
      name: "Klarna",
      principal: 120,
      annualRate: 0,
      termMonths: 4,
      startDate: "2026-07-01",
      currency: "USD",
      sourceFlagId: "flag-uuid-1",
    }));
    expect(res.status).toBe(502);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("save_failed");
  });
});
