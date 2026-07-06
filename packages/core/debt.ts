// WLT-28-C — pure amortization formula for outstanding debt balance and the
// DebtSummary DTO type. No I/O — unit-testable without a database. Called by the
// API layer at read time; the result is never stored (always derived on demand).

/** The API-layer DTO returned by GET /api/debts and POST /api/debts. */
export interface DebtSummary {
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

function calendarMonthsElapsed(startDate: string, asOf: string): number {
  const [sy, sm] = startDate.split("-").map(Number);
  const [ay, am] = asOf.split("-").map(Number);
  return (ay - sy) * 12 + (am - sm);
}

/**
 * Calculates the estimated outstanding balance for a debt at a given date.
 *
 * Interest-bearing (annualRate > 0): standard amortization formula
 *   B(n) = P * ((1+r)^N - (1+r)^n) / ((1+r)^N - 1)
 *   where r = annualRate/12, N = termMonths, n = monthsElapsed.
 *
 * Zero-rate (0%-BNPL, annualRate === 0): linear amortization
 *   B(n) = principal * (termMonths - n) / termMonths
 *
 * Returns 0 when monthsElapsed >= termMonths (fully amortized; never negative).
 * startDate and asOf are ISO date strings (YYYY-MM-DD).
 */
export function calculateOutstandingBalance({
  principal,
  annualRate,
  termMonths,
  startDate,
  asOf,
}: {
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
  asOf: string;
}): number {
  const n = Math.max(0, calendarMonthsElapsed(startDate, asOf));
  if (n >= termMonths) return 0;

  if (annualRate === 0) {
    return principal * (termMonths - n) / termMonths;
  }

  const r = annualRate / 12;
  const powN = Math.pow(1 + r, termMonths);
  const powElapsed = Math.pow(1 + r, n);
  return principal * (powN - powElapsed) / (powN - 1);
}
