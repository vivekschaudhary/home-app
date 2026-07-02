// WLT-27-6 AC-3 — unit tests for APPLE_CARD_PRESET and detectPreset / getPreset.
// regression: false  e2e: false

import { describe, expect, it } from "vitest";
import { APPLE_CARD_PRESET, detectPreset, getPreset } from "./apple-card";

// Exact headers as confirmed from Apple support doc HT211489 (see apple-card.ts
// file-level comment for hardware-validation status).
const CONFIRMED_HEADERS = [
  "Transaction Date",
  "Clearing Date",
  "Description",
  "Merchant",
  "Category",
  "Type",
  "Amount (USD)",
];

describe("detectPreset", () => {
  it("returns 'apple-card' when all required headers are present (AC-3)", () => {
    expect(detectPreset(CONFIRMED_HEADERS)).toBe("apple-card");
  });

  it("returns null for unknown CSV headers (AC-3)", () => {
    expect(detectPreset(["Date", "Description", "Amount", "Balance"])).toBeNull();
  });

  it("returns null for empty header list", () => {
    expect(detectPreset([])).toBeNull();
  });

  it("is order-independent — returns preset id regardless of column order", () => {
    // Set-based detection: column order in the file should not matter.
    const shuffled = [...CONFIRMED_HEADERS].reverse();
    expect(detectPreset(shuffled)).toBe("apple-card");
  });

  it("returns null when any required header is missing", () => {
    const missingAmount = CONFIRMED_HEADERS.filter((h) => h !== "Amount (USD)");
    expect(detectPreset(missingAmount)).toBeNull();
  });

  it("returns null when headers are wrong case (case-sensitive match)", () => {
    const wrongCase = CONFIRMED_HEADERS.map((h) => h.toLowerCase());
    expect(detectPreset(wrongCase)).toBeNull();
  });
});

describe("getPreset", () => {
  it("returns APPLE_CARD_PRESET for id 'apple-card'", () => {
    expect(getPreset("apple-card")).toBe(APPLE_CARD_PRESET);
  });

  it("returns null for an unknown preset id", () => {
    expect(getPreset("chase")).toBeNull();
    expect(getPreset("boa")).toBeNull();
  });
});

describe("APPLE_CARD_PRESET shape and column mapping", () => {
  it("has id 'apple-card' and name 'Apple Card'", () => {
    expect(APPLE_CARD_PRESET.id).toBe("apple-card");
    expect(APPLE_CARD_PRESET.name).toBe("Apple Card");
  });

  it("headers contains all expected Apple Card column names", () => {
    expect(APPLE_CARD_PRESET.headers).toEqual(CONFIRMED_HEADERS);
  });

  it("amountSigned is true (negative amount → debit purchase, positive → credit refund)", () => {
    expect(APPLE_CARD_PRESET.amountSigned).toBe(true);
  });

  it("maps 'Amount (USD)' to the amount column", () => {
    expect(APPLE_CARD_PRESET.mapping.amount).toBe("Amount (USD)");
  });

  it("maps 'Transaction Date' to the date column", () => {
    expect(APPLE_CARD_PRESET.mapping.date).toBe("Transaction Date");
  });

  it("maps 'Merchant' to the description column", () => {
    expect(APPLE_CARD_PRESET.mapping.description).toBe("Merchant");
  });

  it("maps 'Category' to the category column", () => {
    expect(APPLE_CARD_PRESET.mapping.category).toBe("Category");
  });

  it("direction field is empty string (direction inferred from amountSigned)", () => {
    expect(APPLE_CARD_PRESET.mapping.direction).toBe("");
  });
});
