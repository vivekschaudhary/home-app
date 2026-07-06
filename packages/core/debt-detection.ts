// WLT-28-A — BNPL + loan detection constants. Stored here (not hardcoded in the
// Inngest job) so the detection job imports them without duplication, and quarterly
// maintenance is a single-file code change with no Inngest or DB work required.
// The detection job uses these with Postgres ILIKE ANY — all patterns are lowercase.

// Quarterly review: add/remove patterns as providers change statement descriptors.
export const BNPL_MERCHANT_PATTERNS: string[] = [
  "%klarna%",
  "%afterpay%",
  "%affirm%",
  "%sezzle%",
  "%zip.co%",
  "%quadpay%",
];

// The Plaid category value matched against transactions.category for loan payment detection.
export const LOAN_PAYMENTS_PLAID_CATEGORY: string = "LOAN_PAYMENTS";

// Loan servicer merchant-name ILIKE patterns. Quarterly review: add/remove entries
// as new servicers become common or existing ones change statement descriptors.
export const LOAN_SERVICER_MERCHANT_PATTERNS: string[] = [
  "%navient%",
  "%mohela%",
  "%wells fargo auto%",
  "%ford motor credit%",
  "%sallie mae%",
  "%great lakes%",
  "%nelnet%",
  "%fedloan%",
  "%ally financial%",
  "%capital one auto%",
];
