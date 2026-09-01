import { describe, expect, it } from "vitest";
import {
  canonicalCategoryKey,
  effectiveCategory,
  matchRuleAssignments,
  normalizeMerchant,
  resolveCategory,
  transfersToAutoAssign,
} from "./categories";
import { humanizeCategory } from "./recap";

describe("effectiveCategory (WLT-22-2 — saved ?? Plaid)", () => {
  it("the SAVED category wins over Plaid's", () => {
    expect(effectiveCategory("FOOD_AND_DRINK", "Rent")).toBe("Rent");
  });

  it("an UNTOUCHED transaction falls back to Plaid's", () => {
    expect(effectiveCategory("FOOD_AND_DRINK", null)).toBe("FOOD_AND_DRINK");
    expect(effectiveCategory("FOOD_AND_DRINK", undefined)).toBe("FOOD_AND_DRINK");
  });

  it("null Plaid + no saved → null (display humanizes to 'Other')", () => {
    expect(effectiveCategory(null, null)).toBeNull();
    expect(effectiveCategory(undefined, undefined)).toBeNull();
  });

  it("a saved category resolves even when Plaid's is null", () => {
    expect(effectiveCategory(null, "Rent")).toBe("Rent");
  });
});

describe("resolveCategory (against an assignment map)", () => {
  const assignments = new Map<string, string>([["plaid:acct:txn-1", "Rent"]]);

  it("uses the saved name when the dedupKey has an assignment", () => {
    expect(resolveCategory({ dedupKey: "plaid:acct:txn-1", category: "RENT_AND_UTILITIES" }, assignments)).toBe("Rent");
  });

  it("falls back to Plaid for an unassigned dedupKey", () => {
    expect(resolveCategory({ dedupKey: "plaid:acct:txn-2", category: "FOOD_AND_DRINK" }, assignments)).toBe(
      "FOOD_AND_DRINK",
    );
  });

  // FIX-2026-09-01 — the canonical fold. Without it an unassigned
  // `GENERAL_MERCHANDISE` row and an unassigned `General merchandise` row group
  // into two budget buckets that RENDER with the same label.
  describe("with a canonical name map", () => {
    const canonical = new Map<string, string>([["general merchandise", "General merchandise"]]);

    it("folds a provider spelling onto the user's display name", () => {
      expect(
        resolveCategory({ dedupKey: "plaid:acct:txn-3", category: "GENERAL_MERCHANDISE" }, assignments, canonical),
      ).toBe("General merchandise");
    });

    it("folds a CSV spelling onto the SAME name (the two now agree)", () => {
      expect(
        resolveCategory({ dedupKey: "csv:acct:hash", category: "general_merchandise" }, assignments, canonical),
      ).toBe("General merchandise");
    });

    it("leaves an unknown category as its raw string", () => {
      expect(resolveCategory({ dedupKey: "plaid:acct:txn-4", category: "TRAVEL" }, assignments, canonical)).toBe(
        "TRAVEL",
      );
    });

    it("folds a SAVED name too, so a merged-away spelling still lands right", () => {
      const saved = new Map<string, string>([["plaid:acct:txn-5", "GENERAL_MERCHANDISE"]]);
      expect(resolveCategory({ dedupKey: "plaid:acct:txn-5", category: null }, saved, canonical)).toBe(
        "General merchandise",
      );
    });

    it("null stays null (no map lookup on 'Other')", () => {
      expect(resolveCategory({ dedupKey: "plaid:acct:txn-6", category: null }, assignments, canonical)).toBeNull();
    });

    it("omitting the map preserves the old behaviour exactly", () => {
      expect(resolveCategory({ dedupKey: "plaid:acct:txn-3", category: "GENERAL_MERCHANDISE" }, assignments)).toBe(
        "GENERAL_MERCHANDISE",
      );
    });
  });
});

describe("canonicalCategoryKey (FIX-2026-09-01 — the duplicate-category identity)", () => {
  it("collapses the underscore/space/case variants the display function already merged", () => {
    // The exact bug: these three RENDER identically via humanizeCategory but were
    // three separate rows, because the DB index keys on lower(name).
    for (const variant of ["GENERAL_MERCHANDISE", "General merchandise", "general_merchandise", "General Merchandise"]) {
      expect(canonicalCategoryKey(variant)).toBe("general merchandise");
    }
  });

  it("agrees with humanizeCategory — same canonical key ⇔ same rendered label", () => {
    const variants = ["CAR_INSURANCE", "Car insurance", "car   insurance"];
    const labels = new Set(variants.map(humanizeCategory));
    const keys = new Set(variants.map(canonicalCategoryKey));
    expect(labels.size).toBe(1);
    expect(keys.size).toBe(1);
  });

  it("keeps genuinely different categories distinct", () => {
    expect(canonicalCategoryKey("Rent")).not.toBe(canonicalCategoryKey("Rent & Utilities"));
    expect(canonicalCategoryKey("FOOD_AND_DRINK")).not.toBe(canonicalCategoryKey("FOOD"));
  });

  it("is idempotent — re-applying to a stored key is a no-op", () => {
    for (const raw of ["GENERAL_MERCHANDISE", "  Car   insurance  ", "Rent"]) {
      const once = canonicalCategoryKey(raw);
      expect(canonicalCategoryKey(once)).toBe(once);
    }
  });

  it("trims surrounding + repeated separators", () => {
    expect(canonicalCategoryKey("  Car  _ insurance  ")).toBe("car insurance");
  });

  it("null/undefined/blank → empty string", () => {
    expect(canonicalCategoryKey(null)).toBe("");
    expect(canonicalCategoryKey(undefined)).toBe("");
    expect(canonicalCategoryKey("   ")).toBe("");
    expect(canonicalCategoryKey("___")).toBe("");
  });
});

describe("normalizeMerchant (WLT-22-3 — the rule match key)", () => {
  it("lowercases + canonicalizes a merchant to a stable key across Plaid name variants (INC-2026-06-19)", () => {
    // The bug: Plaid emits varying merchant_name for the same merchant, so the
    // exact-match rule key missed new transactions. The key now collapses store
    // numbers, ".com"/format noise, and punctuation so the variants converge.
    for (const variant of ["Walmart", "Walmart.com", "WAL-MART", "Walmart  Supercenter #1234", "WALMART ONLINE"]) {
      expect(normalizeMerchant(variant)).toBe("walmart");
    }
    expect(normalizeMerchant("  STARBUCKS   #123 ")).toBe("starbucks");
    expect(normalizeMerchant("Starbucks #456")).toBe("starbucks");
  });
  it("keeps genuinely-different merchants distinct (precision — no over-merge)", () => {
    expect(normalizeMerchant("Walmart Pharmacy")).toBe("walmartpharmacy");
    expect(normalizeMerchant("Walmart Pharmacy")).not.toBe(normalizeMerchant("Walmart"));
  });
  it("is idempotent (safe to re-apply to an already-stored key)", () => {
    expect(normalizeMerchant(normalizeMerchant("Walmart.com"))).toBe("walmart");
    expect(normalizeMerchant(normalizeMerchant("Walmart Pharmacy"))).toBe("walmartpharmacy");
  });
  it("null / blank → empty string", () => {
    expect(normalizeMerchant(null)).toBe("");
    expect(normalizeMerchant("   ")).toBe("");
    expect(normalizeMerchant("#1234")).toBe(""); // a bare store number → no merchant key
  });
});

describe("matchRuleAssignments (WLT-22-3 — which transactions a rule writes)", () => {
  const rules = [{ merchantNorm: "starbucks", categoryId: "cat-coffee", ruleId: "rule-1" }];

  it("writes 'rule' to every matching transaction (normalized), regardless of case/spacing", () => {
    const out = matchRuleAssignments(
      [
        { dedupKey: "dk-1", merchant: "STARBUCKS" },
        { dedupKey: "dk-2", merchant: "  starbucks " },
        { dedupKey: "dk-3", merchant: "Whole Foods" }, // no rule → skipped
      ],
      new Set(),
      rules,
    );
    expect(out.map((m) => m.dedupKey).sort()).toEqual(["dk-1", "dk-2"]);
    expect(out.every((m) => m.categoryId === "cat-coffee" && m.ruleId === "rule-1")).toBe(true);
  });

  it("respects the caller's owner-set: an EXPLICIT remember (empty set) overrides a prior user choice; sync (set) protects it (FIX-2026-06-20)", () => {
    const flc = [{ merchantNorm: "flc dining", categoryId: "cat-edu", ruleId: "r-flc" }];
    const txn = [{ dedupKey: "dk-2025", merchant: "FLC Dining" }];
    // sync-time apply (the row is user-owned) → protected, not touched
    expect(matchRuleAssignments(txn, new Set(["dk-2025"]), flc)).toEqual([]);
    // explicit "always categorize this merchant" passes an EMPTY owner-set → the
    // prior user choice is overridden (the bug: previously the set was always full)
    expect(matchRuleAssignments(txn, new Set(), flc)).toEqual([{ dedupKey: "dk-2025", categoryId: "cat-edu", ruleId: "r-flc" }]);
  });

  it("NEVER writes over a 'user' override — the user's explicit choice wins", () => {
    const out = matchRuleAssignments(
      [
        { dedupKey: "dk-1", merchant: "Starbucks" }, // user-owned → excluded
        { dedupKey: "dk-2", merchant: "Starbucks" },
      ],
      new Set(["dk-1"]),
      rules,
    );
    expect(out.map((m) => m.dedupKey)).toEqual(["dk-2"]);
  });

  it("returns nothing when no merchant matches a rule", () => {
    expect(matchRuleAssignments([{ dedupKey: "dk-1", merchant: "Costco" }], new Set(), rules)).toEqual([]);
  });

  it("matches ENTITY-first (Plaid merchant_entity_id) across any name, with the name as fallback (WLT-22-4)", () => {
    const walmart = [{ merchantNorm: "walmart", categoryId: "cat-grocery", ruleId: "r-wm", merchantEntityId: "ent-wm" }];
    const out = matchRuleAssignments(
      [
        // entity matches even though the NAME would never normalize to "walmart"
        { dedupKey: "dk-1", merchant: "WM SUPERCTR 88 LLC", merchantEntityId: "ent-wm" },
        // no entity → falls back to the canonical name (still matches)
        { dedupKey: "dk-2", merchant: "Walmart.com", merchantEntityId: null },
        // a different entity + a non-matching name → no match
        { dedupKey: "dk-3", merchant: "Costco", merchantEntityId: "ent-costco" },
        // neither entity nor a matching name → unmatchable (the irreducible floor)
        { dedupKey: "dk-4", merchant: null, merchantEntityId: null },
      ],
      new Set(),
      walmart,
    );
    expect(out.map((m) => m.dedupKey).sort()).toEqual(["dk-1", "dk-2"]);
    expect(out.every((m) => m.categoryId === "cat-grocery")).toBe(true);
  });

  it("entity match wins even when the transaction's NAME would match a different rule", () => {
    const rulesMixed = [
      { merchantNorm: "walmart", categoryId: "cat-grocery", ruleId: "r-wm", merchantEntityId: "ent-wm" },
      { merchantNorm: "target", categoryId: "cat-shopping", ruleId: "r-tg" }, // name-only rule
    ];
    // a txn whose entity is Walmart's but whose (mislabeled) name normalizes to "target"
    const out = matchRuleAssignments([{ dedupKey: "dk-1", merchant: "Target", merchantEntityId: "ent-wm" }], new Set(), rulesMixed);
    expect(out).toEqual([{ dedupKey: "dk-1", categoryId: "cat-grocery", ruleId: "r-wm" }]);
  });

  it("matches a merchant rule across Plaid name VARIANTS — the INC-2026-06-19 fix", () => {
    const walmart = [{ merchantNorm: "walmart", categoryId: "cat-grocery", ruleId: "r-wm" }];
    const out = matchRuleAssignments(
      [
        { dedupKey: "dk-1", merchant: "Walmart" },
        { dedupKey: "dk-2", merchant: "Walmart.com" },
        { dedupKey: "dk-3", merchant: "WAL-MART" },
        { dedupKey: "dk-4", merchant: "Walmart Supercenter #1234" },
        { dedupKey: "dk-5", merchant: "Walmart Pharmacy" }, // a DIFFERENT merchant → must NOT match
        { dedupKey: "dk-6", merchant: null }, // no name → can't match
      ],
      new Set(),
      walmart,
    );
    expect(out.map((m) => m.dedupKey).sort()).toEqual(["dk-1", "dk-2", "dk-3", "dk-4"]);
    expect(out.every((m) => m.categoryId === "cat-grocery")).toBe(true);
  });

  it("on a canonical-key collision (two legacy rows) the NEWEST rule wins — deterministically, regardless of load order (review BLOCKER)", () => {
    // The pre-fix DB was unique on the OLD raw key, so these two rows coexisted;
    // both now canonicalize to "walmart". The newest updated_at must win, and the
    // outcome must NOT depend on the order readRules() returned the rows.
    const older = { merchantNorm: "walmart.com", categoryId: "cat-old", ruleId: "r-a", updatedAt: "2026-06-01T00:00:00Z" };
    const newer = { merchantNorm: "walmart supercenter #1234", categoryId: "cat-new", ruleId: "r-b", updatedAt: "2026-06-18T00:00:00Z" };
    const txns = [{ dedupKey: "dk-1", merchant: "Walmart" }];
    expect(matchRuleAssignments(txns, new Set(), [older, newer])).toEqual([{ dedupKey: "dk-1", categoryId: "cat-new", ruleId: "r-b" }]);
    expect(matchRuleAssignments(txns, new Set(), [newer, older])).toEqual([{ dedupKey: "dk-1", categoryId: "cat-new", ruleId: "r-b" }]);
  });

  it("ignores a rule whose key canonicalizes to empty (e.g. a number-only legacy key)", () => {
    expect(matchRuleAssignments([{ dedupKey: "dk-1", merchant: "Walmart" }], new Set(), [{ merchantNorm: "#9999", categoryId: "x", ruleId: "r" }])).toEqual([]);
  });

  it("re-canonicalizes a LEGACY rule key stored before the fix (so old rules match new variants)", () => {
    // a rule created pre-fix may have stored a variant key like "walmart supercenter"
    const legacy = [{ merchantNorm: "walmart supercenter", categoryId: "cat-grocery", ruleId: "r-old" }];
    const out = matchRuleAssignments(
      [
        { dedupKey: "dk-1", merchant: "Walmart" },
        { dedupKey: "dk-2", merchant: "Walmart.com" },
      ],
      new Set(),
      legacy,
    );
    expect(out.map((m) => m.dedupKey).sort()).toEqual(["dk-1", "dk-2"]);
  });
});

describe("transfersToAutoAssign (WLT-22-5 — which txns route to the protected bucket)", () => {
  const txns = [
    { dedupKey: "t-transfer", kind: "transfer" },
    { dedupKey: "t-payment", kind: "payment" }, // a credit-card payment
    { dedupKey: "t-mortgage", kind: "spend" }, // LOAN_PAYMENTS mortgage → spend
    { dedupKey: "t-fee", kind: "fee" }, // a bank fee is real spend
    { dedupKey: "t-income", kind: "income" }, // a credit, never spending
    { dedupKey: "t-groceries", kind: "spend" },
  ];

  it("selects ONLY transfer + payment kinds (fee/income/spend are never set aside)", () => {
    expect(transfersToAutoAssign(txns, new Set()).sort()).toEqual(["t-payment", "t-transfer"]);
  });

  it("never re-assigns a transaction the user already owns (user's choice wins)", () => {
    expect(transfersToAutoAssign(txns, new Set(["t-transfer"]))).toEqual(["t-payment"]);
  });

  it("returns nothing when there are no transfers/payments", () => {
    expect(transfersToAutoAssign([{ dedupKey: "x", kind: "spend" }], new Set())).toEqual([]);
  });
});
