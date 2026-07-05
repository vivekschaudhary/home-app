// WLT-28-C — amortization balance calculation (pure, no IO). Outstanding balance is
// DERIVED at read time from (principal, annualRate, termMonths, startDate) — never
// stored. O(1) computation regardless of transaction history size.

/** Parameters for the amortization formula. */
export interface BalanceParams {
  /** Original loan amount in the loan's currency (positive). */
  principal: number;
  /** Annual interest rate as a decimal (0.05 = 5%; 0 = BNPL interest-free). */
  annualRate: number;
  /** Total loan term in integer months (positive). */
  termMonths: number;
  /** ISO date 'YYYY-MM-DD' — loan origination / first payment date. */
  startDate: string;
  /** ISO date 'YYYY-MM-DD' — the "as of" date (typically today). */
  asOf: string;
}

/**
 * Calculate estimated outstanding balance using standard amortization.
 *
 * - 0%-rate BNPL: `principal × (remaining months / total months)` (linear).
 * - Interest-bearing: `P × [(1+r)^n − (1+r)^k] / [(1+r)^n − 1]` (standard).
 * - Past maturity (k ≥ n): returns 0 (fully paid off).
 * - Malformed dates: returns `principal` as a safe fallback.
 *
 * Rounds to 2 decimal places (cent precision). Labeled "estimated outstanding" in
 * the UI — actual outstanding may differ if payments were skipped or accelerated.
 */
export function calculateOutstandingBalance({ principal, annualRate, termMonths, startDate, asOf }: BalanceParams): number {
  if (principal <= 0 || termMonths <= 0) return 0;

  const startMs = Date.parse(startDate);
  const asOfMs = Date.parse(asOf);
  if (Number.isNaN(startMs) || Number.isNaN(asOfMs)) return principal;

  const daysElapsed = Math.max(0, (asOfMs - startMs) / 86_400_000);
  // Floor: count only complete payment periods elapsed (a partial month hasn't
  // triggered the next payment yet). 30.4375 = average days per month.
  const monthsElapsed = Math.floor(daysElapsed / 30.4375);

  if (monthsElapsed >= termMonths) return 0;

  const r = annualRate / 12;
  if (r === 0) {
    // 0%-rate BNPL: linear decay over term months.
    const remaining = termMonths - monthsElapsed;
    return Math.max(0, Math.round((principal * remaining / termMonths) * 100) / 100);
  }

  // Standard amortization: P × [(1+r)^n − (1+r)^k] / [(1+r)^n − 1]
  const n = termMonths;
  const k = monthsElapsed;
  const factor = Math.pow(1 + r, n);
  const elapsedFactor = Math.pow(1 + r, k);
  const balance = principal * (factor - elapsedFactor) / (factor - 1);
  return Math.max(0, Math.round(balance * 100) / 100);
}

/** The DTO returned by GET /api/debts and POST /api/debts.
 * `outstandingBalance` is always computed server-side, never stored. */
export interface DebtDTO {
  id: string;
  name: string;
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
  currency: string;
  outstandingBalance: number;
  sourceFlagId: string | null;
  createdAt: string;
  updatedAt: string;
}
