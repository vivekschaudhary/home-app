import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// WLT-28-4 (AC-26) — orthogonality invariant. The debt overlay is orthogonal to the
// spend/category/budget/subscription axis. The debt read/write path must NEVER import
// the category resolver or budget/spend helpers, or a debt operation could silently
// affect budget totals or the spending dashboard. Mirrors followups.guard.test.ts.
// Tagged: regression: true, e2e: false
const ROOT = join(__dirname, "..", "..");
const DEBT_FILES = ["app/lib/debts.ts", "packages/db/debts.ts"];
const FORBIDDEN = [
  "effectiveCategory",
  "readCategoryAssignments",
  "counts_as_spending",
  "countsAsSpending",
  "buildBudgetRows",
  "computeMonthlySeries",
];

describe("debts orthogonality guard (WLT-28-4 AC-26)", () => {
  for (const rel of DEBT_FILES) {
    it(`${rel} never touches the category/budget/spend axis`, () => {
      const src = readFileSync(join(ROOT, rel), "utf8");
      for (const token of FORBIDDEN) {
        expect(src, `${rel} must not reference ${token} (orthogonality)`).not.toContain(token);
      }
    });
  }
});
