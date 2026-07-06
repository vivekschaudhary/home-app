// WLT-28-2 — unit tests for detection constants.
// Tagged: regression: false, e2e: false

import { describe, expect, it } from "vitest";
import {
  BNPL_MERCHANT_PATTERNS,
  LOAN_PAYMENTS_PLAID_CATEGORY,
  LOAN_SERVICER_MERCHANT_PATTERNS,
} from "./debt-detection";

// AC-1 + AC-2 + AC-3: required values are present
describe("BNPL_MERCHANT_PATTERNS — required providers (AC-1)", () => {
  it("contains all six required BNPL provider patterns", () => {
    expect(BNPL_MERCHANT_PATTERNS).toContain("%klarna%");
    expect(BNPL_MERCHANT_PATTERNS).toContain("%afterpay%");
    expect(BNPL_MERCHANT_PATTERNS).toContain("%affirm%");
    expect(BNPL_MERCHANT_PATTERNS).toContain("%sezzle%");
    expect(BNPL_MERCHANT_PATTERNS).toContain("%zip.co%");
    expect(BNPL_MERCHANT_PATTERNS).toContain("%quadpay%");
  });
});

describe("LOAN_PAYMENTS_PLAID_CATEGORY — required value (AC-2)", () => {
  it("equals 'LOAN_PAYMENTS'", () => {
    expect(LOAN_PAYMENTS_PLAID_CATEGORY).toBe("LOAN_PAYMENTS");
  });
});

describe("LOAN_SERVICER_MERCHANT_PATTERNS — required servicers (AC-3)", () => {
  it("contains all ten required servicer patterns", () => {
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%navient%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%mohela%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%wells fargo auto%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%ford motor credit%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%sallie mae%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%great lakes%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%nelnet%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%fedloan%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%ally financial%");
    expect(LOAN_SERVICER_MERCHANT_PATTERNS).toContain("%capital one auto%");
  });
});

// AC-9: pattern format validation — applies to both BNPL and servicer lists
function validatePatternList(label: string, patterns: string[]): void {
  describe(`${label} — pattern format (AC-9)`, () => {
    it("every pattern is a non-empty string", () => {
      for (const p of patterns) {
        expect(typeof p, `pattern: ${p}`).toBe("string");
        expect(p.length, `pattern: ${p}`).toBeGreaterThan(0);
      }
    });

    it("every pattern starts with '%'", () => {
      for (const p of patterns) {
        expect(p.startsWith("%"), `pattern '${p}' must start with %`).toBe(true);
      }
    });

    it("every pattern ends with '%'", () => {
      for (const p of patterns) {
        expect(p.endsWith("%"), `pattern '${p}' must end with %`).toBe(true);
      }
    });

    it("no uppercase letters (patterns are used with ILIKE)", () => {
      for (const p of patterns) {
        expect(p, `pattern '${p}' must be lowercase`).toBe(p.toLowerCase());
      }
    });

    it("no bare '*' wildcard (Postgres ILIKE uses %, not *)", () => {
      for (const p of patterns) {
        expect(p, `pattern '${p}' must not contain bare *`).not.toMatch(/\*/);
      }
    });
  });
}

validatePatternList("BNPL_MERCHANT_PATTERNS", BNPL_MERCHANT_PATTERNS);
validatePatternList("LOAN_SERVICER_MERCHANT_PATTERNS", LOAN_SERVICER_MERCHANT_PATTERNS);
