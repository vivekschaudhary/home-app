import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// WLT-28 orthogonality guard — the debt overlay is orthogonal to the category,
// budget, and subscription axes. The debt read/write path must never flow through
// the category resolver, the subscription detector, or the budget/spend helpers.
// Mirrors followups.guard.test.ts.
const ROOT = join(__dirname, "..", "..");
const DEBT_FILES = [
  "app/lib/debts.ts",
  "packages/db/debts.ts",
  "packages/core/debt.ts",
  "packages/core/debt-detection.ts",
];
const FORBIDDEN = [
  "effectiveCategory",
  "readCategoryAssignments",
  "countsAsSpending",
  "buildBudgetRows",
  "computeMonthlySeries",
];

describe("debt orthogonality guard (WLT-28)", () => {
  for (const rel of DEBT_FILES) {
    it(`${rel} never touches the category/budget axis`, () => {
      const src = readFileSync(join(ROOT, rel), "utf8");
      for (const token of FORBIDDEN) {
        expect(src, `${rel} must not reference ${token} (orthogonality)`).not.toContain(token);
      }
    });
  }
});
