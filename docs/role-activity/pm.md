# PM Role Activity Log

Append-only. Per `[fractal-retro]` (canon v0.3.17): log recurring patterns, HITL edits, dispute clusters, and moat-eval gaps. Cite evidence + instance count.

---

## 2026-06-28 — WLT-27 draft-brief (re-authored after HITL rejection)

**Bet:** WLT-27 — Manual Account Entry + CSV Import + Multi-Region Account Isolation
**Action:** Re-authored `docs/bets/WLT-27/brief.md` from scratch — prior file contained PM step-2 response text, not brief content (flagged by delivery-manager step-4 and HITL rejection step-3). Research was complete and approved architecture was present; this pass consumed both.
**Key decisions captured in DRI log:** scope sequencing (A→B→C not bundled), two-flag release strategy (MANUAL_ACCOUNTS_ENABLED / MULTI_CURRENCY_ACCOUNTS_ENABLED), CSV-first over OFX/QFX, no cross-currency conversion in WLT-27.
**n/a disciplines applied:** 5 items explicitly flagged unanswerable (first-party demand signal, Apple Pay per-user volume, segment overlap, credit union failure rate, CFPB legal outcome) — all `n/a — <reason>` per `[cite-or-mark-na]`.
**HITL pattern note (instance 1 for this bet):** Prior PM pass wrote step output into brief.md instead of the actual artifact. Recurrence signal: watch for orchestrator harness mis-routing where a PM's narrative output is written to the artifact file path. Recommend: PM output should never be the artifact; the artifact is what PM writes to disk.
**Status:** `proposed` — awaiting human approval.

---

## 2026-06-28 — WLT-27 decompose-bet-to-story

**Bet:** WLT-27 — Manual Account Entry + CSV Import + Multi-Region Account Isolation
**Stories decomposed:** 6 (WLT-27-1 through WLT-27-6)
**Backlog shape:**

| ID | Title | Type | Priority | Depends On |
|----|-------|------|----------|------------|
| WLT-27-1 | Currency-Awareness Fix (SpendingTxn.currency) | task | P1 | — |
| WLT-27-2 | Manual Account Backend (Route Handlers + DB) | story | P1 | WLT-27-1 |
| WLT-27-3 | Manual Account Form UI | story | P1 | WLT-27-2 |
| WLT-27-4 | CSV Import Backend | story | P1 | WLT-27-1, WLT-27-2 |
| WLT-27-5 | CSV Import Wizard UI | story | P2 | WLT-27-3, WLT-27-4 |
| WLT-27-6 | Currency Region Switcher | story | P2 | WLT-27-1, WLT-27-3 |

**Sequencing rationale:** WLT-27-1 is a hard prerequisite (currency fix + dedup null-providerAccountId fix) and must land first. WLT-27-2 (backend API) enables WLT-27-3 (form UI) and WLT-27-4 (import backend). WLT-27-5 (wizard UI) requires both the accounts page (WLT-27-3) and the import API (WLT-27-4). WLT-27-6 (region switcher) requires the currency fix (WLT-27-1) and the accounts page (WLT-27-3).

**Standard Experience Checklist:** all 6 stories have every category covered by ≥1 AC or `n/a — <reason>`. No empty categories.

**Data-mutating stories with E2E cleanup ACs:** WLT-27-2 (AC6), WLT-27-3 (AC8), WLT-27-4 (AC5), WLT-27-5 (AC7). WLT-27-1 and WLT-27-6 create no persistent data — no cleanup obligation.

**Mirror:** no MCP Jira/Linear connector configured — skip logged as DRI Decision below.

**DRI Decision:** [2026-06-28] [PM] Mirror to Jira/Linear skipped — no MCP connector configured in compass/config.yaml. Stories live in `docs/bets/WLT-27/stories/`. Area: process.

---

## 2026-06-29 — WLT-27-5 arbitrate-dispute: currency filter BLOCKER

**Branch:** `feat/WLT-27-5-work`  
**Parties:** Reviewer (raised BLOCKER) vs. Engineer (implemented fix)

### Dispute summary

Reviewer raised a BLOCKER against `/api/budget/transactions`: the category drill-down was not filtering transactions to the active currency, so a multi-currency user viewing EUR would see a EUR-filtered budget summary row but a drill-down total summing all currencies — breaking the "honesty contract" established in WLT-22-1 (drill total must reconcile to the budget row).

### Arbitration verdict: **Reviewer correct. BLOCKER resolved at `dfb2f61`.**

**Evidence reviewed:**

| Layer | File | Finding |
|---|---|---|
| DB query | `app/lib/budget.ts:282` | `.eq("currency", currency)` — correct; scopes the debit fetch to the active region |
| Route handler | `app/api/budget/transactions/route.ts:27-30` | Reads `?currency=` param, validates ISO_4217_RE, defaults "USD", passes to `readCategoryTransactions` |
| Client call | `app/lib/budget-client.ts:82-84` | Appends `&currency=<code>` when non-USD; omits for USD (matches route handler's default) |
| Component wiring | `app/(app)/budget/BudgetClient.tsx:211,217` | `fetchCategoryTransactions(category, view.asOfMonth, currency)` — `currency` in `useCallback` dependency array |

The fix at commit `dfb2f61` correctly closes the gap across all four layers. The reviewer's concern was a real data-integrity defect (not a style or preference issue): a non-USD user would have seen a drill total that disagreed with the budget row, silently, with no error. **The BLOCKER was legitimate.** The engineer's fix is complete and correct.

**Decision:** BLOCKER cleared against `dfb2f61`. Reviewer should re-approve at this SHA per `[re-verify-after-blocker-fix-commit]` — a generic "approved" does not clear this; the clear must reference the current HEAD.

**No further engineering changes required.**

**DRI Decision:** [2026-06-29] [PM] Arbitrated BLOCKER on WLT-27-5 drill-down currency filter. Reviewer correct; fix at `dfb2f61` is complete. Cleared against that SHA. Area: product-integrity.
