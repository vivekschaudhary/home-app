// @wealth/core — domain logic: intents, goals, the workflow/block engine.
// Auth observability contract (WLT-5 funnel events + audit actions). The auth
// mechanics (validation, AAL2, WebAuthn) live in @vc1023/passkey-2fa.
export * from "./funnel";
export * from "./audit";
export * from "./intent";
export * from "./workflow";
export * from "./recap";
export * from "./anomaly";
export * from "./budget";
export * from "./categories";
export * from "./subscriptions";
export * from "./dashboard-spend";
export * from "./debt-detection";
export * from "./debt";
