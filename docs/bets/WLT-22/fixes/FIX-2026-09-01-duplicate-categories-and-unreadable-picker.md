---
id: FIX-2026-09-01-duplicate-categories-and-unreadable-picker
type: fix
bet: WLT-22
story: WLT-22-2
status: in-review
severity: P2
reported_by: operator (dogfooding)
created: 2026-09-01
area_tags: [spending, categorization, data, ux]
---

# Fix: the category picker lists duplicates and is too long to read; some categories are missing entirely

## Triage

- **Report:** "The current categories are so many it's difficult to read, also they repeat." Separately: "the categories in the [SQL] result are different than what shows in the category screen — e.g. I see `GENERAL_MERCHANDISE`, `Car insurance`, but I don't see them in the dropdown."
- **Severity:** **P2** — categorization usability + a correctness edge (spend splits across two buckets that render identically; some categories are un-pickable and therefore un-budgetable). No data loss, no security.
- **Affected:** WLT-22-2 (the category spine + picker), plus every grouping reader that buckets by the resolved category string.

## Root cause

**Three distinct causes behind one symptom.**

1. **The duplicates are real rows.** `humanizeCategory` (display) lowercases **and** collapses `[_\s]+`, so Plaid's `GENERAL_MERCHANDISE` and a CSV Category column's `General merchandise` render as the same label. `0011`'s uniqueness is `(user_id, lower(name))` — and `general_merchandise` ≠ `general merchandise` — so the index never caught them. The picker legitimately showed one category twice.

2. **The list grows unbounded.** `ensureSeededCategories` inserts one row per **distinct string** on `transactions.category` — Plaid's taxonomy *plus* arbitrary free text from every imported CSV's Category column (`app/api/accounts/[id]/import/route.ts` passes `row.category` through verbatim). Nothing caps or groups them.

3. **The picker had no affordances.** `CategoryPicker` rendered the full list flat in a `w-64` menu with no `max-h`, no scroll, and no filter — so a long list ran off the viewport.

**Plus the missing-categories half:** `ensureSeededCategories` read `transactions.category` **unpaginated**. PostgREST caps the response at **1000 rows**, so a provider category appearing only on transactions beyond the cap was never seeded — visible on the ledger, absent from the picker, impossible to budget. This is the *same defect class* as [FIX-2026-06-20b](FIX-2026-06-20b-rule-apply-1000-row-cap.md) / [FIX-2026-06-20c](FIX-2026-06-20c-budget-read-1000-row-cap.md), which paginated the sibling reads in `packages/db/categories.ts`; **this call site was missed in that sweep.**

## Fix

- **`canonicalCategoryKey` (`packages/core/categories.ts`)** — the canonical identity of a category name: lowercase → split `[_\s]+` → join with a single space. Idempotent (same contract as `normalizeMerchant`). Mirrored in SQL as `category_canonical_key(text)`.
- **`canonicalDisplayName` + the readers** — merging the rows is **not sufficient on its own**: `transactions.category` stays raw and provider-owned, so an *unassigned* `GENERAL_MERCHANDISE` row and an unassigned `General merchandise` row would still land in two budget buckets. Every grouping reader (budget ×2, recap, dashboard-spend, ledger, anomaly-scan) now folds the resolved string through a per-user `canonicalKey → display name` map (`readCanonicalCategoryNames`), so no surface disagrees — the brief's #1 guardrail. Optional param ⇒ omitting it preserves prior behaviour exactly.
- **Migration `0025_category_canonical_merge.sql`** — merge duplicate rows per user (survivor: `custom` > `system` > `seed`, then oldest). Repoints `transaction_categories` and `category_rules` (both collision-free by their unique constraints); folds `budgets.category` (a **text name** with `unique (user_id, category)` — the one step that *can* collide: keep the survivor's row, drop the loser's, since a budget is a declared cap, not an additive quantity). Then adds `unique (user_id, category_canonical_key(name))` to prevent recurrence.
- **Seeding + create guards (`app/lib/categories.ts`)** — `categoriesToSeed` de-duplicates on the canonical key (across the batch *and* against existing rows); `createCategory` rejects a canonical clash as `duplicate`.
- **The 1000-row cap** — the seed's `transactions.category` read now goes through `readAllPaged`, ordered by `id` (a *unique* key, per that helper's stated contract — ordering by the non-unique `category` would let rows shift between windows and be skipped).
- **Picker UX (`CategoryPicker.tsx`)** — `max-h-64 overflow-y-auto` scroll container plus a type-to-filter input matching on the humanized label. The filter is deliberately **not** a `MenuItem` (Headless UI would treat it as a navigable option and steal keystrokes); non-navigation keys `stopPropagation` so the menu's roving focus still works. Create / extra actions stay outside the scroll area. Copy in `COPY.budgetRecat` per the copy-source-of-truth rule.

## Verification

- `canonicalCategoryKey` unit suite: the underscore/space/case variants, agreement with `humanizeCategory`, idempotency, distinctness of genuinely different names, blank/separator-only input.
- `resolveCategory` with a canonical map: provider spelling, CSV spelling, saved-name folding, unknown key passthrough, `null`, and map-omitted parity.
- `categoriesToSeed` canonical de-dup: both directions, within-batch, non-collision, separator-only.
- Picker filter UI test (`BudgetClient.test.tsx`): filters by humanized label, empty state, clears back to the full list.
- Full gate: **683 tests pass**, typecheck clean, eslint clean, Compass consistency check `CONSISTENT`, 160 orchestrator tests OK.

## ⚠️ NOT verified — the migration has not been executed

No local Postgres or Docker was available in this session, so `0025` **has never been run against a real database**. Given `0011`'s own history (a syntax error that shipped precisely because the SQL had never executed — see [OPS-2](../../../ops/OPS-2.md)), this must not merge on the test suite alone. Required before merge: CI's all-migrations loop must go green, and the dry-run `SELECT` embedded at the bottom of the migration must be run against a prod snapshot to review exactly which rows merge and which budgets collide.

## DRI Log

### Decisions
- [2026-09-01] [Engineer] **Fold at the shared resolver rather than rewriting `transactions.category`** — rationale: `transactions` is provider-owned and re-syncable by design (WLT-22-2's founding split); rewriting it would destroy the raw provider signal and be undone by the next sync — area: data/architecture — alternatives: normalize provider strings at ingest (loses the raw value); fold per-caller (would let surfaces disagree) — reversibility: easy (the map is optional)
- [2026-09-01] [Engineer] **On a budget collision, keep the survivor's cap and delete the loser's — never sum** — rationale: a budget is a user-declared ceiling; summing two limits silently *raises* it, which is the one failure mode the user would not notice — area: correctness — alternatives: sum (rejected), keep max (same objection), prompt the user (no UI surface for a migration) — reversibility: hard (needs a backup)
- [2026-09-01] [Engineer] **Pre-push sweep on `lower(name)`: annotated `architecture.md` + `WLT-22-2/story.md`; deliberately did NOT touch `docs/ops/OPS-2.md`** — rationale: the OPS-2 mention is a *historical incident narrative* quoting the original 2026-06-17 syntax error verbatim; rewriting it would falsify the record of what actually happened. The two design docs describe the live contract and were amended — area: docs — reversibility: easy
- [2026-09-01] [Engineer] **Fold ALL budgets by canonical key, not just those matching a loser's exact name** — rationale: a budget saved against a raw provider string would otherwise orphan once the resolver groups that spend under the survivor's display name — area: correctness — reversibility: hard

### Risks
- [2026-09-01] [Engineer] **The migration is unexecuted (no DB available this session)** — likelihood: n/a — impact: high (it deletes rows and repoints budgets) — mitigation: CI migration loop + the embedded dry-run `SELECT` against a snapshot, both required before merge; take a backup — area: data
- [2026-09-01] [Engineer] **`canonicalCategoryKey` (TS) and `category_canonical_key` (SQL) can drift** — likelihood: medium — impact: high (the unique index and the app would disagree about what a duplicate is) — mitigation: cross-referencing comments in both files; a pre-push grep on either name — area: correctness
- [2026-09-01] [Engineer] **The seed read still pulls N transaction rows to compute a handful of distinct values** — likelihood: n/a — impact: low (bounded, runs on category reads) — mitigation: a `distinct` RPC is the efficiency follow-on; pagination is the minimal *correct* change — area: perf

### Follow-ups (logged, NOT in this PR)
- **Description-based categorization.** Rules match only on `merchant` / `merchant_entity_id`. CSV-imported rows are ingested with `merchant: null`, and many real rows (e.g. `NON-WF ATM WITHDRAWAL AUTHORIZED ON 08/21 2320 BROADWAY AVE …`) carry their identity **only** in the description. Such transactions can never be generalized by a rule — `canRemember` is false and each one needs a manual pick forever. This is the operator's original report and is a **separate feature**, larger than this fix.
- **CSV `dedup_key` is description-sensitive.** `csv:<accountId>:sha256(occurredOn|amount|description)` — re-importing the same transaction with any description change (different export format, casing, a trailing reference) produces a new key and silently loses its saved category.
