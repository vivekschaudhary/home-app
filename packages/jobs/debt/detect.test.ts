// WLT-28-3 integration tests for the debt detection job.
// Tagged: regression: false, e2e: false (all tests in this file).
//
// Strategy: mock @vc1023/passkey-2fa to control what the Supabase service-role
// client returns and capture what it writes; mock ../client to expose the handler.
// Tests verify: detection happy paths (AC-7, AC-11, AC-12), idempotency (AC-8),
// dismissed/accepted flag preservation (AC-9, AC-10), direction filter (AC-13),
// and the DEBT_DETECTION_ENABLED env guard (AC-14).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOAN_PAYMENTS_PLAID_CATEGORY } from "@wealth/core";

// ---- Fixtures -----------------------------------------------------------

const TEST_USER = "user-detect-test-001";
const BNPL_DEDUP = "klarna-tx-001";
const LOAN_CAT_DEDUP = "loan-cat-tx-001";
const SERVICER_DEDUP = "navient-tx-001";

// ---- Shared mutable state (reset in beforeEach) -------------------------

type TxRow = {
  id: string;
  dedup_key: string;
  merchant: string | null;
  category: string | null;
  direction: string;
  amount: number;
  account_id: string;
  occurred_on: string;
};

type FlagRow = {
  user_id: string;
  dedup_key: string;
  flag_type: string;
  source: string;
};

type UpsertCall = { rows: FlagRow[]; options: Record<string, unknown> };

type QueryResult = { data: unknown[] | null; error: null };

const state = {
  transactions: [] as TxRow[],
  upsertInserted: [] as FlagRow[],
  upsertCalls: [] as UpsertCall[],
  // Capture eq() calls on the transactions query for direction-filter assertions
  transactionEqCalls: [] as Array<{ col: string; val: unknown }>,
  accountConnections: [{ user_id: TEST_USER }] as Array<{ user_id: string }>,
  manualAccounts: [] as Array<{ user_id: string }>,
};

// ---- Mock builders -------------------------------------------------------

function makeSelectChain(getRows: () => unknown[]) {
  const chain: Record<string, unknown> = {
    select: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
  };
  Object.defineProperty(chain, "then", {
    get() {
      return (res: (v: QueryResult) => void) => res({ data: getRows(), error: null });
    },
  });
  return chain;
}

function makeTransactionChain() {
  const chain: Record<string, unknown> = {
    select: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    eq: vi.fn().mockImplementation((col: string, val: unknown) => {
      state.transactionEqCalls.push({ col, val });
      return chain;
    }),
  };
  Object.defineProperty(chain, "then", {
    get() {
      return (res: (v: QueryResult) => void) => res({ data: state.transactions, error: null });
    },
  });
  return chain;
}

function makeFlagChain() {
  return {
    upsert: (rows: FlagRow[], options: Record<string, unknown>) => {
      state.upsertCalls.push({ rows, options });
      const selectChain: Record<string, unknown> = {
        select: vi.fn().mockReturnThis(),
      };
      Object.defineProperty(selectChain, "then", {
        get() {
          return (res: (v: QueryResult) => void) => res({ data: state.upsertInserted, error: null });
        },
      });
      return selectChain;
    },
  };
}

// ---- Step runner ---------------------------------------------------------

function makeStep() {
  return {
    run: async (_name: string, fn: () => Promise<unknown>) => fn(),
  };
}

// ---- Module mocks --------------------------------------------------------

vi.mock("@vc1023/passkey-2fa", () => ({
  createServiceSupabase: () => ({
    from: (table: string) => {
      if (table === "account_connections") return makeSelectChain(() => state.accountConnections);
      if (table === "financial_accounts") return makeSelectChain(() => state.manualAccounts);
      if (table === "transactions") return makeTransactionChain();
      if (table === "transaction_flags") return makeFlagChain();
      return makeSelectChain(() => []);
    },
  }),
}));

vi.mock("../client", () => ({
  inngest: {
    createFunction: (
      _meta: unknown,
      _trigger: unknown,
      fn: (ctx: { step: ReturnType<typeof makeStep> }) => unknown,
    ) => ({ _handler: fn }),
  },
}));

// ---- Lifecycle -----------------------------------------------------------

beforeEach(() => {
  state.transactions = [];
  state.upsertInserted = [];
  state.upsertCalls = [];
  state.transactionEqCalls = [];
  state.accountConnections = [{ user_id: TEST_USER }];
  state.manualAccounts = [];
  process.env.DEBT_DETECTION_ENABLED = "true";
  vi.clearAllMocks();
});

afterEach(() => {
  delete process.env.DEBT_DETECTION_ENABLED;
  vi.restoreAllMocks();
});

// ---- Helper --------------------------------------------------------------

async function runDetect() {
  const { debtDetectionDaily } = await import("./detect");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (debtDetectionDaily as any)._handler({ step: makeStep() });
}

// ---- Tests ---------------------------------------------------------------

describe("debtDetectionDaily — env guard (AC-14)", () => {
  it("returns { skipped: true } when DEBT_DETECTION_ENABLED is absent", async () => {
    delete process.env.DEBT_DETECTION_ENABLED;
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "KLARNA* PURCHASE", category: null, direction: "debit", amount: 50, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    const result = await runDetect();
    expect(result).toEqual({ skipped: true });
    expect(state.upsertCalls).toHaveLength(0);
  });

  it("returns { skipped: true } when DEBT_DETECTION_ENABLED='false'", async () => {
    process.env.DEBT_DETECTION_ENABLED = "false";
    const result = await runDetect();
    expect(result).toEqual({ skipped: true });
    expect(state.upsertCalls).toHaveLength(0);
  });
});

describe("debtDetectionDaily — BNPL merchant detection (AC-7)", () => {
  it("writes a debt flag for a KLARNA merchant transaction", async () => {
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "KLARNA* PURCHASE", category: null, direction: "debit", amount: 50, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    state.upsertInserted = [{ user_id: TEST_USER, dedup_key: BNPL_DEDUP, flag_type: "debt", source: "auto" }];

    const result = await runDetect();

    expect(result.candidatesWritten).toBe(1);
    expect(result.usersScanned).toBe(1);
    expect(state.upsertCalls).toHaveLength(1);
    expect(state.upsertCalls[0].rows[0]).toMatchObject({
      user_id: TEST_USER,
      dedup_key: BNPL_DEDUP,
      flag_type: "debt",
      source: "auto",
    });
    expect(state.upsertCalls[0].options).toMatchObject({
      onConflict: "user_id,dedup_key,flag_type",
      ignoreDuplicates: true,
    });
  });

  it("returns correct summary shape: asOf string, usersScanned, candidatesWritten", async () => {
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "AFTERPAY", category: null, direction: "debit", amount: 25, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    state.upsertInserted = [{ user_id: TEST_USER, dedup_key: BNPL_DEDUP, flag_type: "debt", source: "auto" }];

    const result = await runDetect();

    expect(typeof result.asOf).toBe("string");
    expect(result.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.usersScanned).toBe(1);
    expect(result.candidatesWritten).toBe(1);
  });
});

describe("debtDetectionDaily — idempotency (AC-8)", () => {
  it("candidatesWritten=0 when the flag already exists (ON CONFLICT DO NOTHING fires)", async () => {
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "KLARNA* PURCHASE", category: null, direction: "debit", amount: 50, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];

    // First run: upsert inserts the new row
    state.upsertInserted = [{ user_id: TEST_USER, dedup_key: BNPL_DEDUP, flag_type: "debt", source: "auto" }];
    const first = await runDetect();
    expect(first.candidatesWritten).toBe(1);

    // Second run: simulate conflict (row already exists → DB returns empty)
    state.upsertCalls = [];
    state.upsertInserted = [];
    const second = await runDetect();
    expect(second.candidatesWritten).toBe(0);
    // Upsert was still attempted (not short-circuited by the job)
    expect(state.upsertCalls).toHaveLength(1);
    // Conflict prevention is via ignoreDuplicates — DB handles it
    expect(state.upsertCalls[0].options.ignoreDuplicates).toBe(true);
  });
});

describe("debtDetectionDaily — dismissed flag not overwritten (AC-9)", () => {
  it("candidatesWritten=0 when the dismissed flag already exists (conflict fires, dismissed_at preserved)", async () => {
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "KLARNA* PURCHASE", category: null, direction: "debit", amount: 50, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    // Simulate: dismissed row exists → ON CONFLICT DO NOTHING → DB returns empty
    state.upsertInserted = [];

    const result = await runDetect();

    expect(result.candidatesWritten).toBe(0);
    // Upsert attempted with ignoreDuplicates so dismissed_at is never reset
    expect(state.upsertCalls).toHaveLength(1);
    expect(state.upsertCalls[0].options.ignoreDuplicates).toBe(true);
    // Job writes source='auto'; DB preserves the existing dismissed row unchanged
    expect(state.upsertCalls[0].rows[0].source).toBe("auto");
  });
});

describe("debtDetectionDaily — accepted flag not overwritten (AC-10)", () => {
  it("candidatesWritten=0 when source='user' flag exists (conflict fires, user acceptance preserved)", async () => {
    state.transactions = [
      { id: "t1", dedup_key: BNPL_DEDUP, merchant: "KLARNA* PURCHASE", category: null, direction: "debit", amount: 50, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    // Simulate: source='user' row exists → ON CONFLICT DO NOTHING → DB returns empty
    state.upsertInserted = [];

    const result = await runDetect();

    expect(result.candidatesWritten).toBe(0);
    expect(state.upsertCalls).toHaveLength(1);
    // Job always writes source='auto'; DB ON CONFLICT DO NOTHING preserves source='user'
    expect(state.upsertCalls[0].rows[0].source).toBe("auto");
    expect(state.upsertCalls[0].options.ignoreDuplicates).toBe(true);
  });
});

describe("debtDetectionDaily — Plaid LOAN_PAYMENTS category (AC-11)", () => {
  it("writes a debt flag for a LOAN_PAYMENTS category transaction", async () => {
    state.transactions = [
      { id: "t2", dedup_key: LOAN_CAT_DEDUP, merchant: "SOME BANK LOAN SVC", category: LOAN_PAYMENTS_PLAID_CATEGORY, direction: "debit", amount: 300, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    state.upsertInserted = [{ user_id: TEST_USER, dedup_key: LOAN_CAT_DEDUP, flag_type: "debt", source: "auto" }];

    const result = await runDetect();

    expect(result.candidatesWritten).toBe(1);
    expect(state.upsertCalls[0].rows[0]).toMatchObject({
      dedup_key: LOAN_CAT_DEDUP,
      flag_type: "debt",
      source: "auto",
    });
  });
});

describe("debtDetectionDaily — loan servicer merchant (AC-12)", () => {
  it("writes a debt flag for a NAVIENT PAYMENT transaction", async () => {
    state.transactions = [
      { id: "t3", dedup_key: SERVICER_DEDUP, merchant: "NAVIENT PAYMENT", category: null, direction: "debit", amount: 250, account_id: "acct-1", occurred_on: "2026-07-01" },
    ];
    state.upsertInserted = [{ user_id: TEST_USER, dedup_key: SERVICER_DEDUP, flag_type: "debt", source: "auto" }];

    const result = await runDetect();

    expect(result.candidatesWritten).toBe(1);
    expect(state.upsertCalls[0].rows[0].dedup_key).toBe(SERVICER_DEDUP);
  });
});

describe("debtDetectionDaily — credit transactions excluded (AC-13)", () => {
  it("includes direction='debit' filter and writes no flag when query returns nothing (credit excluded)", async () => {
    // The DB's direction='debit' filter would exclude the credit tx — mock returns empty.
    state.transactions = [];

    await runDetect();

    // direction='debit' eq filter must be present in the query
    const directionCalls = state.transactionEqCalls.filter((c) => c.col === "direction");
    expect(directionCalls).toHaveLength(1);
    expect(directionCalls[0].val).toBe("debit");
    // No upsert attempted when no matching transactions returned
    expect(state.upsertCalls).toHaveLength(0);
  });
});

describe("debtDetectionDaily — user listing (mirrors anomalyScanDaily pattern)", () => {
  it("includes manual-account-only users in the detection fan-out", async () => {
    const MANUAL_USER = "user-manual-only";
    state.accountConnections = [];
    state.manualAccounts = [{ user_id: MANUAL_USER }];
    state.transactions = [];

    const result = await runDetect();

    expect(result.usersScanned).toBe(1);
  });

  it("de-duplicates users that appear in both connections and manual accounts", async () => {
    const BOTH_USER = "user-both-accts";
    state.accountConnections = [{ user_id: TEST_USER }, { user_id: BOTH_USER }];
    state.manualAccounts = [{ user_id: BOTH_USER }];
    state.transactions = [];

    const result = await runDetect();

    // TEST_USER + BOTH_USER = 2, not 3
    expect(result.usersScanned).toBe(2);
  });

  it("returns early with usersScanned=0 when no users exist", async () => {
    state.accountConnections = [];
    state.manualAccounts = [];

    const result = await runDetect();

    expect(result.usersScanned).toBe(0);
    expect(result.candidatesWritten).toBe(0);
    expect(state.upsertCalls).toHaveLength(0);
  });
});
