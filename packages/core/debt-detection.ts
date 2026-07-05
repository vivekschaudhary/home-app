// WLT-28-A — detection pattern constants for the debt overlay. All patterns use
// lowercase string-contains matching (the detection job lowercases merchant before
// comparing). Stored as exported constants so quarterly maintenance is a one-file
// config edit + deploy — no Inngest/DB changes required.
//
// QUARTERLY REVIEW: validate each BNPL and servicer pattern against current
// production transactions.merchant values. BNPL providers occasionally change
// their bank statement descriptors. Confirm with ops before each quarterly deploy.

/** Substrings matching BNPL payment transactions (matched case-insensitively against
 * transactions.merchant). Trimmed: no leading/trailing percent — the detection job
 * applies a .includes() check. */
export const BNPL_MERCHANT_PATTERNS: readonly string[] = [
  "klarna",
  "afterpay",
  "affirm",
  "sezzle",
  "zip.co",
  "quadpay",
  "zip pay",
  "splitit",
];

/** The Plaid LOAN_PAYMENTS category value — matches servicer payments via Plaid's
 * own classification. Used as an OR-filter alongside merchant-name patterns. */
export const LOAN_PAYMENTS_PLAID_CATEGORY = "LOAN_PAYMENTS";

/** Substrings matching known loan servicer merchant names (auto loans, student loans,
 * personal-loan servicers). Matched case-insensitively. Maintained quarterly. */
export const LOAN_SERVICER_MERCHANT_PATTERNS: readonly string[] = [
  "navient",
  "mohela",
  "aidvantage",
  "nelnet",
  "sallie mae",
  "great lakes",
  "fedloan",
  "edfinancial",
  "cornerstone student",
  "wells fargo auto",
  "wells fargo home",
  "ford motor credit",
  "gm financial",
  "toyota financial",
  "honda financial",
  "hyundai motor finance",
  "nissan motor acceptance",
  "ally financial",
  "chase auto",
  "capital one auto",
  "usaa auto",
  "carmax auto",
  "td auto finance",
  "santander consumer",
];

/** Returns true if the given merchant (lowercased) matches any BNPL pattern. */
export function isBnplMerchant(merchant: string): boolean {
  const m = merchant.toLowerCase();
  return BNPL_MERCHANT_PATTERNS.some((p) => m.includes(p));
}

/** Returns true if the given merchant (lowercased) matches any loan servicer pattern. */
export function isLoanServicerMerchant(merchant: string): boolean {
  const m = merchant.toLowerCase();
  return LOAN_SERVICER_MERCHANT_PATTERNS.some((p) => m.includes(p));
}

/** Returns true if the transaction is a debt candidate (BNPL, Plaid category, or servicer). */
export function isDebtTransaction(merchant: string | null, category: string | null): boolean {
  if (category?.toUpperCase() === LOAN_PAYMENTS_PLAID_CATEGORY) return true;
  if (!merchant) return false;
  return isBnplMerchant(merchant) || isLoanServicerMerchant(merchant);
}
