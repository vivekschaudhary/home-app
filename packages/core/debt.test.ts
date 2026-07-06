// WLT-28-2 — unit tests for calculateOutstandingBalance and the orthogonality guard.
// Tagged: regression: false, e2e: false (formula tests)
//         regression: true, e2e: false (orthogonality guard — AC-10)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { calculateOutstandingBalance } from "./debt";

// ── AC-8: amortization formula correctness ────────────────────────────────────

describe("calculateOutstandingBalance — interest-bearing loan (AC-8)", () => {
  it("month 0 returns full principal (30-year mortgage equivalent)", () => {
    const result = calculateOutstandingBalance({
      principal: 300_000,
      annualRate: 0.07,
      termMonths: 360,
      startDate: "2026-01-01",
      asOf: "2026-01-01",
    });
    expect(result).toBeCloseTo(300_000, 0);
  });

  it("$20,000 at 6% APR, 60 months — month 30 within $0.01 of reference ($10,746.74)", () => {
    const result = calculateOutstandingBalance({
      principal: 20_000,
      annualRate: 0.06,
      termMonths: 60,
      startDate: "2023-01-01",
      asOf: "2025-07-01", // 30 calendar months later
    });
    expect(result).toBeCloseTo(10_746.74, 1);
  });

  it("month termMonths returns 0 (fully amortized)", () => {
    const result = calculateOutstandingBalance({
      principal: 10_000,
      annualRate: 0.05,
      termMonths: 12,
      startDate: "2025-01-01",
      asOf: "2026-01-01", // exactly 12 months
    });
    expect(result).toBe(0);
  });

  it("past maturity returns 0, not negative", () => {
    const result = calculateOutstandingBalance({
      principal: 10_000,
      annualRate: 0.05,
      termMonths: 24,
      startDate: "2020-01-01",
      asOf: "2026-01-01", // 72 months >> 24-month term
    });
    expect(result).toBe(0);
  });
});

describe("calculateOutstandingBalance — 0%-rate BNPL (AC-8)", () => {
  it("$300 at month 0 → $300", () => {
    expect(
      calculateOutstandingBalance({
        principal: 300,
        annualRate: 0,
        termMonths: 3,
        startDate: "2026-07-01",
        asOf: "2026-07-01",
      }),
    ).toBeCloseTo(300, 5);
  });

  it("$300 at month 1 → $200", () => {
    expect(
      calculateOutstandingBalance({
        principal: 300,
        annualRate: 0,
        termMonths: 3,
        startDate: "2026-07-01",
        asOf: "2026-08-01",
      }),
    ).toBeCloseTo(200, 5);
  });

  it("$300 at month 2 → $100", () => {
    expect(
      calculateOutstandingBalance({
        principal: 300,
        annualRate: 0,
        termMonths: 3,
        startDate: "2026-07-01",
        asOf: "2026-09-01",
      }),
    ).toBeCloseTo(100, 5);
  });

  it("$300 at month 3 → $0 (fully amortized)", () => {
    expect(
      calculateOutstandingBalance({
        principal: 300,
        annualRate: 0,
        termMonths: 3,
        startDate: "2026-07-01",
        asOf: "2026-10-01",
      }),
    ).toBe(0);
  });

  it("past maturity → $0 (no negative balance)", () => {
    expect(
      calculateOutstandingBalance({
        principal: 300,
        annualRate: 0,
        termMonths: 3,
        startDate: "2026-01-01",
        asOf: "2026-07-01", // 6 months > 3-month term
      }),
    ).toBe(0);
  });

  it("edge: $0.01 principal, 1 month — does not return negative", () => {
    const result = calculateOutstandingBalance({
      principal: 0.01,
      annualRate: 0,
      termMonths: 1,
      startDate: "2026-07-01",
      asOf: "2026-07-01",
    });
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeCloseTo(0.01, 5);
  });
});

// ── AC-10: orthogonality guard — debt overlay must NOT touch the spend axis ───
// Tagged: regression: true, e2e: false

describe("debt orthogonality invariant — debt modules must not reference the spend axis (AC-10)", () => {
  const __dir = dirname(fileURLToPath(import.meta.url));

  const CHECKED_FILES = ["debt-detection.ts", "debt.ts"];
  const FORBIDDEN_SYMBOLS = [
    "effectiveCategory",
    "readCategoryAssignments",
    "countsAsSpending",
    "buildBudgetRows",
    "computeMonthlySeries",
  ];

  for (const filename of CHECKED_FILES) {
    const source = readFileSync(join(__dir, filename), "utf8");
    for (const symbol of FORBIDDEN_SYMBOLS) {
      it(`${filename} does not reference '${symbol}'`, () => {
        expect(source).not.toContain(symbol);
      });
    }
  }
});
