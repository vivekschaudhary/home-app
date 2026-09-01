import { describe, expect, it } from "vitest";
import { categoriesToSeed } from "./categories";

// WLT-22-2 — the cold-start seeding logic (pure): the user's DISTINCT provider
// categories become their own `categories` rows, kind from the essential set.
describe("categoriesToSeed", () => {
  it("seeds the distinct provider categories present in the user's data", () => {
    const rows = categoriesToSeed(["FOOD_AND_DRINK", "FOOD_AND_DRINK", "TRAVEL", null], []);
    expect(rows.map((r) => r.name).sort()).toEqual(["FOOD_AND_DRINK", "TRAVEL"]);
    expect(rows.every((r) => r.source === "seed")).toBe(true);
  });

  it("classifies kind from the built-in essential allow-list", () => {
    const rows = categoriesToSeed(["FOOD_AND_DRINK", "TRAVEL"], []);
    expect(rows.find((r) => r.name === "FOOD_AND_DRINK")?.kind).toBe("essential");
    expect(rows.find((r) => r.name === "TRAVEL")?.kind).toBe("discretionary");
  });

  it("is idempotent — skips categories the user already has (case-insensitive)", () => {
    const rows = categoriesToSeed(["FOOD_AND_DRINK", "TRAVEL"], ["food_and_drink"]);
    expect(rows.map((r) => r.name)).toEqual(["TRAVEL"]);
  });

  it("drops null categories (the 'Other' bucket isn't a seeded category)", () => {
    expect(categoriesToSeed([null, null], [])).toEqual([]);
  });

  it("WLT-22-5 — never seeds TRANSFER_IN/TRANSFER_OUT/INCOME as spend categories (they route to the protected bucket)", () => {
    const rows = categoriesToSeed(["FOOD_AND_DRINK", "TRANSFER_IN", "TRANSFER_OUT", "INCOME"], []);
    const names = rows.map((r) => r.name);
    expect(names).toContain("FOOD_AND_DRINK");
    expect(names).not.toContain("TRANSFER_IN");
    expect(names).not.toContain("TRANSFER_OUT");
    expect(names).not.toContain("INCOME");
  });

  // FIX-2026-09-01 — the duplicate-category bug. lower(name) treated these as
  // different, so BOTH were seeded and the picker showed one category twice.
  describe("canonical de-duplication", () => {
    it("skips a provider spelling of a category the user already has", () => {
      // The user's CSV created "General merchandise"; Plaid then sends
      // GENERAL_MERCHANDISE. They humanize identically — seed neither twice.
      const rows = categoriesToSeed(["GENERAL_MERCHANDISE"], ["General merchandise"]);
      expect(rows).toEqual([]);
    });

    it("skips a CSV spelling of a seeded provider category", () => {
      const rows = categoriesToSeed(["General merchandise"], ["GENERAL_MERCHANDISE"]);
      expect(rows).toEqual([]);
    });

    it("de-duplicates variants WITHIN one batch (keeps the first seen)", () => {
      const rows = categoriesToSeed(["GENERAL_MERCHANDISE", "General merchandise", "general merchandise"], []);
      expect(rows.map((r) => r.name)).toEqual(["GENERAL_MERCHANDISE"]);
    });

    it("still seeds genuinely different categories", () => {
      const rows = categoriesToSeed(["Car insurance", "Car repair"], []);
      expect(rows.map((r) => r.name).sort()).toEqual(["Car insurance", "Car repair"]);
    });

    it("drops a name that canonicalizes to empty (separators only)", () => {
      expect(categoriesToSeed(["___", "   "], [])).toEqual([]);
    });
  });
});
