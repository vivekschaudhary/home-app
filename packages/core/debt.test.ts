import { describe, expect, it } from "vitest";
import { calculateOutstandingBalance } from "./debt";

// WLT-28-C — unit tests for the amortization balance formula.
// Reference: Excel PMT / standard amortization tables.

describe("calculateOutstandingBalance", () => {
  describe("0%-rate BNPL (interest-free)", () => {
    const base = { principal: 200, annualRate: 0, termMonths: 4 };

    it("returns principal at month 0 (same start date)", () => {
      // day 0: floor(0/30.4375)=0 months elapsed, 4 remaining → 200
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-01-01" })).toBe(200);
    });

    it("returns 75% after ~1 complete month", () => {
      // day 31: floor(31/30.4375)=1 month elapsed, 3 remaining → 150
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-02-01" })).toBe(150);
    });

    it("returns 50% after ~2 complete months", () => {
      // day 62: floor(62/30.4375)=2 months elapsed, 2 remaining → 100
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-03-04" })).toBe(100);
    });

    it("returns 25% after ~3 complete months", () => {
      // day 92: floor(92/30.4375)=3 months elapsed, 1 remaining → 50
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-04-03" })).toBe(50);
    });

    it("returns 0 at term_months (fully paid)", () => {
      // day 122: floor(122/30.4375)=4 months elapsed → 0
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-05-03" })).toBe(0);
    });

    it("returns 0 past maturity", () => {
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2027-01-01" })).toBe(0);
    });
  });

  describe("interest-bearing loan (5% annual)", () => {
    // $10,000 at 5% annual, 60 months — standard auto loan.
    const base = { principal: 10_000, annualRate: 0.05, termMonths: 60 };
    // Monthly payment ≈ $188.71 (PMT formula)

    it("returns principal at month 0", () => {
      const bal = calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-01-01" });
      expect(bal).toBe(10_000);
    });

    it("balance is less than principal after 1 month", () => {
      const bal = calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-02-01" });
      expect(bal).toBeGreaterThan(0);
      expect(bal).toBeLessThan(10_000);
    });

    it("balance at month 6 is roughly correct (reference: ~$8,997 for this loan)", () => {
      const bal = calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2026-07-01" });
      // Standard amortization: after 6 payments on $10k@5%/60mo ≈ $8,890 remaining
      expect(bal).toBeGreaterThan(8_500);
      expect(bal).toBeLessThan(9_500);
    });

    it("balance near term_months - 1 is small but positive", () => {
      // Use a date that's unambiguously 59 floor-months after start.
      // 59 × 30.4375 = 1795.8 days → pick 1800 days ≈ 2030-12-06
      const bal = calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2030-12-06" });
      expect(bal).toBeGreaterThan(0);
      // At month 59 of 60 the remaining balance is roughly 1–2 monthly payments ($188.71 each)
      expect(bal).toBeLessThan(500);
    });

    it("returns 0 at term_months", () => {
      // 2031-02-01 is 1826+31=1857 days → floor(1857/30.4375)=61 months elapsed ≥ 60 → 0
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2031-02-01" })).toBe(0);
    });

    it("returns 0 past maturity", () => {
      expect(calculateOutstandingBalance({ ...base, startDate: "2026-01-01", asOf: "2035-01-01" })).toBe(0);
    });
  });

  describe("edge cases", () => {
    it("returns 0 for principal <= 0", () => {
      expect(calculateOutstandingBalance({ principal: 0, annualRate: 0.05, termMonths: 12, startDate: "2026-01-01", asOf: "2026-06-01" })).toBe(0);
    });

    it("returns 0 for termMonths <= 0", () => {
      expect(calculateOutstandingBalance({ principal: 1000, annualRate: 0.05, termMonths: 0, startDate: "2026-01-01", asOf: "2026-06-01" })).toBe(0);
    });

    it("returns principal for malformed startDate", () => {
      expect(calculateOutstandingBalance({ principal: 500, annualRate: 0, termMonths: 6, startDate: "not-a-date", asOf: "2026-06-01" })).toBe(500);
    });

    it("returns principal for malformed asOf", () => {
      expect(calculateOutstandingBalance({ principal: 500, annualRate: 0, termMonths: 6, startDate: "2026-01-01", asOf: "bad" })).toBe(500);
    });

    it("rounds to 2 decimal places", () => {
      const bal = calculateOutstandingBalance({ principal: 100, annualRate: 0, termMonths: 3, startDate: "2026-01-01", asOf: "2026-02-01" });
      expect(bal).toBe(Math.round(bal * 100) / 100);
    });
  });
});
