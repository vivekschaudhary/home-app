// WLT-27-6: Apple Card CSV preset — finalized.
//
// Headers confirmed against Apple support doc HT211489 on 2026-06-29.
// Columns (in order as exported):
//   Transaction Date, Clearing Date, Description, Merchant, Category, Type, Amount (USD)
//
// ⚠ UNVALIDATED AGAINST REAL iOS EXPORT (DRI Risk WLT-27 §Risks[2]):
//   Hardware validation not available in this run. Preset uses Apple support doc
//   HT211489 headers. WLT-27-6 cannot be marked 'shipped' until a device owner
//   confirms these exact headers from an actual iOS export and flips this comment
//   to "Validated against iOS export YYYY-MM-DD."
//
// Sign convention (from HT211489): Amount (USD) is NEGATIVE for purchases/debits
// and POSITIVE for refunds/credits. The wizard's direction resolution must apply:
//   amount < 0 → direction = 'debit', amount = Math.abs(amount)
//   amount >= 0 → direction = 'credit', amount = amount
//
// Date format: MM/DD/YYYY (wizard converts to YYYY-MM-DD before sending to the API).

export interface CsvPreset {
  /** Stable machine id used by detectPreset, getPreset, and as the preset identifier. */
  id: string;
  name: string;
  /** Exact column headers expected in the CSV (for auto-detection). */
  headers: readonly string[];
  mapping: {
    date: string;
    description: string;
    amount: string;
    /** Column containing "debit"/"credit" direction text. Empty string = infer from amount sign. */
    direction: string;
    category: string;
  };
  /** True when the amount column is signed: negative = debit (purchase), positive = credit (refund). */
  amountSigned: boolean;
}

// Headers from Apple support doc HT211489 (see file-level comment re: device validation).
export const APPLE_CARD_PRESET: CsvPreset = {
  id: "apple-card",
  name: "Apple Card",
  headers: [
    "Transaction Date",
    "Clearing Date",
    "Description",
    "Merchant",
    "Category",
    "Type",
    "Amount (USD)",
  ],
  mapping: {
    date: "Transaction Date",
    description: "Merchant",
    amount: "Amount (USD)",
    direction: "", // infer from sign: negative amount = debit (purchase)
    category: "Category",
  },
  amountSigned: true,
};

// CSV_PRESETS is the registry consulted by detectPreset and getPreset.
export const CSV_PRESETS: CsvPreset[] = [APPLE_CARD_PRESET];

/**
 * Returns the matching preset id if the given headers contain all of a preset's
 * required header columns (order-independent), or null if no match.
 * Order-independent: Apple's iOS export may reorder columns vs. the support doc.
 */
export function detectPreset(headers: string[]): string | null {
  const headerSet = new Set(headers);
  for (const preset of CSV_PRESETS) {
    if (preset.headers.every((h) => headerSet.has(h))) return preset.id;
  }
  return null;
}

export function getPreset(id: string): CsvPreset | null {
  return CSV_PRESETS.find((p) => p.id === id) ?? null;
}
