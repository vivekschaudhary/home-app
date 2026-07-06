// Auth funnel event names — the CONTRACT WLT-5 adopts (story tech notes: "no
// rename later"). Feeds the TTFV clock + WAWU instrumentation. Stored in
// auth_funnel_events (server-side emitter only).
export const FUNNEL_EVENTS = {
  SIGNUP_STARTED: "signup_started",
  SIGNUP_CREDENTIALS_CREATED: "signup_credentials_created",
  MFA_ENROLL_STARTED: "mfa_enroll_started",
  MFA_ENROLLED: "mfa_enrolled",
  TOTP_ENROLL_STARTED: "totp_enroll_started",
  TOTP_ENROLLED: "totp_enrolled",
  SIGNIN_SUCCESS: "signin_success",
  // Aggregation (WLT-2) — ADDITIVE only (existing names + the table stay frozen
  // for WLT-5 per WLT-6's "no rename later"). WLT-5 owns the consolidated funnel.
  ACCOUNT_LINK_STARTED: "account_link_started",
  ACCOUNT_LINKED: "account_linked", // the bet's real-data-activation key_metric
  TRANSACTIONS_SYNCED: "sync_completed",
  ACCOUNT_DISCONNECTED: "account_disconnected",
  CONNECTION_ERROR: "connection_error",
  // Intent (WLT-3) — ADDITIVE; the intent→workflow conversion baseline (WLT-5).
  INTENT_DECLARED: "intent_declared",
  // Workflow engine (WLT-4) — ADDITIVE; intent→workflow→action funnel (WLT-5).
  WORKFLOW_ASSEMBLED: "workflow_assembled",
  ACTION_COMPLETED: "action_completed", // one WorkflowRun = the WAWU unit
  // Recap (WLT-15/WLT-16) — ADDITIVE; the return mechanic. recap_viewed = a
  // returning visit (Day-7 return metric); the recap action reuses
  // action_completed (so WAWU counts it, weekly-repeatable).
  RECAP_VIEWED: "recap_viewed",
  RECAP_ACTION_PROMPTED: "recap_action_prompted",
  // Anomalies (WLT-18) — surfaced once per anomaly (open→surfaced); dismissed on
  // the quiet escape. The "Review it" action reuses action_completed (WAWU).
  ANOMALY_SURFACED: "anomaly_surfaced",
  ANOMALY_DISMISSED: "anomaly_dismissed",
  // Budget (WLT-21) — ADDITIVE; the budget surface's engagement signal.
  // budget_viewed = a visit to /budget; budget_set / budget_cleared = the user
  // setting or removing a category cap (the "active budget engagement" metric).
  BUDGET_VIEWED: "budget_viewed",
  BUDGET_SET: "budget_set",
  BUDGET_CLEARED: "budget_cleared",
  // WLT-21-2 — a user expanded a category's 12-month year-spread (engagement).
  BUDGET_SPREAD_VIEWED: "budget_spread_viewed",
  // WLT-22-1 — a user drilled into a category to see its line items (verify/trust).
  CATEGORY_DRILLDOWN_VIEWED: "category_drilldown_viewed",
  // WLT-22-2 — a user corrected a transaction's category / created a category of
  // their own (the saved-category model; ownership + trust).
  TRANSACTION_RECATEGORIZED: "transaction_recategorized",
  CATEGORY_CREATED: "category_created",
  // WLT-22-3 — a user "remembered a merchant": a rule that categorizes that
  // merchant's transactions (past backfill + future at sync).
  CATEGORY_RULE_CREATED: "category_rule_created",
  // WLT-23-1 — a user opened the Transactions ledger (the all-accounts activity
  // surface). transactions_viewed = a visit to /transactions (return-surface signal).
  TRANSACTIONS_VIEWED: "transactions_viewed",
  // WLT-23-2 — a user applied an account/category filter on the ledger (the
  // "find a charge" engagement signal — whether filters get used).
  TRANSACTIONS_FILTERED: "transactions_filtered",
  // WLT-24-1 — Subscriptions: a user marked/unmarked a recurring charge, and a
  // visit to the Subscriptions surface (adoption of the recurring-spend view).
  SUBSCRIPTION_MARKED: "subscription_marked",
  SUBSCRIPTIONS_VIEWED: "subscriptions_viewed",
  // WLT-24-2 — auto-detection: the detector auto-marked N recurring merchants
  // (source='auto', a signal the user overrides), and the user DISMISSED a
  // subscription (unmark — now a durable soft-delete). Together these make the
  // manual-vs-detected split and the false-positive (dismissal) rate falsifiable.
  SUBSCRIPTION_DETECTED: "subscription_detected",
  SUBSCRIPTION_DISMISSED: "subscription_dismissed",
  // WLT-25-1 — Follow-up overlay: a user flagged a charge "follow up" and resolved
  // one ("done"). The created-AND-resolved loop is the bet's key metric (used + acted
  // on, not write-only); followups_viewed = a visit to the Follow-ups filter.
  TRANSACTION_FOLLOWUP_FLAGGED: "transaction_followup_flagged",
  TRANSACTION_FOLLOWUP_RESOLVED: "transaction_followup_resolved",
  FOLLOWUPS_VIEWED: "followups_viewed",
  // WLT-25-2 — a user re-opened a resolved follow-up (Done → Open). Distinct from
  // _flagged so the "changed my mind" signal is separable from a fresh flag.
  TRANSACTION_FOLLOWUP_REOPENED: "transaction_followup_reopened",
  // WLT-26-1 — Dashboard Intelligence: a user clicked a category spend bar (→ the
  // filtered ledger). The WAWU engagement signal for the chart surface.
  CATEGORY_BAR_CLICKED: "category_bar_clicked",
  // WLT-26-2 — Dashboard Intelligence: anomaly panel events (anomaly_surfaced is
  // already defined above at WLT-18; these are the two new dashboard-panel events).
  ANOMALY_INVESTIGATED: "anomaly_investigated",
  // WLT-28 — Debt Tracker: a debt candidate was surfaced in the transaction feed,
  // dismissed, accepted (debt_created covers both manual + from-candidate), and a
  // visit to the Debt Tracker page (return-visit / adoption signal).
  DEBT_CANDIDATE_SURFACED: "debt_candidate_surfaced",
  DEBT_CANDIDATE_DISMISSED: "debt_candidate_dismissed",
  DEBT_CREATED: "debt_created",
  DEBT_TRACKER_VIEWED: "debt_tracker_viewed",
} as const;

export type FunnelEvent = (typeof FUNNEL_EVENTS)[keyof typeof FUNNEL_EVENTS];
