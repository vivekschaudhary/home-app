"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlaidLink } from "react-plaid-link";
import { AccountCard, Banner, Button, ConfirmDialog, Toast } from "@wealth/ui";
import {
  type AggError,
  type AccountView,
  type ConnectionView,
  type ManualAccountView,
  completeLink,
  disconnectConnection,
  fetchConnections,
  fetchManualAccounts,
  startLink,
  triggerRefresh,
} from "@/app/lib/aggregation-client";
import { COPY } from "@/app/lib/copy";
import { isImporting, statusFor } from "./import-state";
import { CsvImportWizard } from "./CsvImportWizard";
import { ManualAccountForm } from "./ManualAccountForm";
import { EditAccountModal, type EditTarget } from "./EditAccountModal";

function errorCopy(e: AggError): string {
  switch (e) {
    case "cancelled":
      return COPY.aggregationErrors.cancelled;
    case "institutionUnavailable":
      return COPY.aggregationErrors.institutionUnavailable;
    case "network":
      return COPY.aggregationErrors.network;
    default:
      return COPY.aggregationErrors.server;
  }
}

function relativeTime(iso: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function AccountsClient({
  initialConnections,
  manualAccountsEnabled = false,
  multiCurrencyEnabled = false,
}: {
  initialConnections: ConnectionView[];
  manualAccountsEnabled?: boolean;
  multiCurrencyEnabled?: boolean;
}) {
  const [connections, setConnections] = useState<ConnectionView[]>(initialConnections);
  const [manualAccounts, setManualAccounts] = useState<ManualAccountView[]>([]);
  const [consentOpen, setConsentOpen] = useState(false);
  const [manualFormOpen, setManualFormOpen] = useState(false);
  const [csvImportAccount, setCsvImportAccount] = useState<ManualAccountView | null>(null);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<ConnectionView | null>(null);
  const [syncing, setSyncing] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const preSyncRef = useRef<Map<string, string | null>>(new Map());
  // Set of connectionIds that were active (and therefore triggered) at sync time.
  // Completion requires ALL of these to have a changed lastSyncedAt, so a
  // multi-connection household doesn't stop polling after just the first one finishes.
  const activeIdsRef = useRef<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    const [conns, manuals] = await Promise.all([fetchConnections(), fetchManualAccounts()]);
    setConnections(conns);
    setManualAccounts(manuals);
  }, []);

  // On mount: reconcile with live DB state, snapshot the current lastSyncedAt
  // values, then fire a background balance refresh via Inngest. Sequenced so the
  // snapshot reflects the actual DB state at trigger time (not the SSR payload,
  // which could lag if Next.js served a prefetched version).
  useEffect(() => {
    void (async () => {
      const [current, manuals] = await Promise.all([fetchConnections(), fetchManualAccounts()]);
      setConnections(current);
      setManualAccounts(manuals);
      preSyncRef.current = new Map(current.map((c) => [c.connectionId, c.lastSyncedAt]));
      activeIdsRef.current = new Set(
        current.filter((c) => c.healthStatus === "active").map((c) => c.connectionId),
      );
      const triggered = await triggerRefresh();
      if (triggered) setSyncing(true);
    })();
    // Run exactly once on mount. Adding `refresh` or any other dep would re-run
    // this effect on every render cycle, re-triggering the snapshot + background
    // refresh instead of capturing a single point-in-time baseline. StrictMode
    // double-invocation is intentional — the second run snapshots the same data
    // and fires a deduplicated Inngest event (30 s window).
  }, []);

  // While ANY connection is still in its import window, poll so transactions +
  // the settled state surface. Server-derived (created_at) → this resumes after
  // navigating away and back, not just for the session that connected (AC7).
  const anyImporting = connections.some(isImporting);
  useEffect(() => {
    if (!anyImporting) return;
    const t = setInterval(() => {
      void refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [anyImporting, refresh]);

  // While syncing (background balance refresh): poll every 5 s. Skip when
  // anyImporting — that 3 s interval covers it.
  useEffect(() => {
    if (!syncing || anyImporting) return;
    const id = setInterval(() => void refresh(), 5000);
    return () => clearInterval(id);
  }, [syncing, anyImporting, refresh]);

  // Hard stop: give up waiting after 120 s regardless of whether we detected
  // a lastSyncedAt change (covers slow or silently-failed Inngest jobs).
  useEffect(() => {
    if (!syncing) return;
    const t = setTimeout(() => setSyncing(false), 120_000);
    return () => clearTimeout(t);
  }, [syncing]);

  // Detect sync completion: the Inngest job updates last_synced_at once it has
  // written fresh balances. Requires ALL active connections that were triggered
  // to have a changed lastSyncedAt so multi-connection households don't stop
  // polling after only the first one finishes.
  useEffect(() => {
    if (!syncing) return;
    const snapshot = preSyncRef.current;
    const activeIds = activeIdsRef.current;
    if (activeIds.size === 0) {
      setSyncing(false);
      return;
    }
    const allDone = [...activeIds].every((id) => {
      const c = connections.find((conn) => conn.connectionId === id);
      if (!c) return true; // connection removed — treat as done
      const prev = snapshot.get(id) ?? null;
      return c.lastSyncedAt !== null && c.lastSyncedAt !== prev;
    });
    if (allDone) setSyncing(false);
  }, [connections, syncing]);

  const onPlaidSuccess = useCallback(
    async (publicToken: string) => {
      setLinkToken(null);
      setBusy(true);
      const res = await completeLink(publicToken);
      setBusy(false);
      if (!res.ok) {
        setError(errorCopy(res.error));
        return;
      }
      setError(null);
      setToast(COPY.connect.success);
      // The new connection is in its import window → the polling effect takes over.
      await refresh();
    },
    [refresh],
  );

  const { open, ready } = usePlaidLink({
    token: linkToken,
    onSuccess: (publicToken) => {
      void onPlaidSuccess(publicToken);
    },
    onExit: (err) => {
      setLinkToken(null);
      setError(err ? COPY.aggregationErrors.institutionUnavailable : COPY.aggregationErrors.cancelled);
    },
  });

  // Plaid Link is unwrapped — open the provider's own modal once the token is ready.
  useEffect(() => {
    if (linkToken && ready) open();
  }, [linkToken, ready, open]);

  async function beginConnect() {
    setConsentOpen(false);
    setError(null);
    setBusy(true);
    const res = await startLink();
    setBusy(false);
    if (!res.ok) {
      setError(errorCopy(res.error));
      return;
    }
    setLinkToken(res.clientToken);
  }

  async function confirmDisconnect() {
    const target = disconnectTarget;
    if (!target) return;
    setDisconnectTarget(null);
    setConnections((cs) => cs.filter((c) => c.connectionId !== target.connectionId)); // optimistic
    const ok = await disconnectConnection(target.connectionId);
    if (!ok) {
      setError(COPY.aggregationErrors.server);
      await refresh();
    }
  }

  function editTargetForPlaid(conn: ConnectionView, a: AccountView): EditTarget {
    return {
      id: a.id,
      displayName: `${conn.institutionName ?? a.name}${a.mask ? ` ····${a.mask}` : ""}`,
      nickname: a.nickname,
      holderName: a.holderName,
    };
  }

  function editTargetForManual(a: ManualAccountView): EditTarget {
    return {
      id: a.id,
      displayName: a.nickname ?? a.name,
      nickname: a.nickname,
      holderName: a.holderName,
    };
  }

  const hasAccounts = connections.some((c) => c.accounts.length > 0) || connections.length > 0 || manualAccounts.length > 0;

  return (
    <div>
      {/* WLT-20: rendered inside the app shell — the shell provides nav/chrome. */}
      <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-gray-900 outline-none">
        {COPY.accounts.title}
      </h1>

      <section className="mt-6 space-y-4">
        {error ? <Banner variant="error">{error}</Banner> : null}

        {!hasAccounts ? (
          <div className="rounded-md border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
            <h2 className="text-base font-semibold text-gray-900">{COPY.accounts.emptyTitle}</h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-gray-600">{COPY.accounts.emptyBody}</p>
            <div className="mx-auto mt-5 max-w-xs space-y-2">
              <Button onClick={() => setConsentOpen(true)} loading={busy} loadingLabel={COPY.connect.preparing}>
                {COPY.accounts.emptyCta}
              </Button>
              {manualAccountsEnabled ? (
                <Button variant="secondary" onClick={() => setManualFormOpen(true)}>
                  {COPY.manualAccount.addCta}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <ul className="space-y-2">
              {connections.flatMap((conn) => {
                const { status, label } = statusFor(conn);
                return conn.accounts.map((a) => (
                  <AccountCard
                    key={a.id}
                    institutionName={conn.institutionName}
                    accountName={a.nickname ?? a.name}
                    kind={a.kind}
                    mask={a.mask}
                    balance={a.balanceCurrent}
                    balanceAvailable={a.balanceAvailable}
                    status={status}
                    statusLabel={label}
                    lastSyncedLabel={
                      conn.lastSyncedAt
                        ? COPY.accounts.rowLastSynced.replace("{time}", relativeTime(conn.lastSyncedAt))
                        : null
                    }
                    ariaLabel={`${conn.institutionName ?? a.name} ${a.kind}${a.mask ? ` ending in ${a.mask}` : ""} — ${label}${a.balanceCurrent ? `, current balance ${a.balanceCurrent}` : ""}${a.balanceAvailable ? `, available balance ${a.balanceAvailable}` : ""}`}
                    action={
                      <span className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => setEditTarget(editTargetForPlaid(conn, a))}
                          className="text-xs font-medium text-gray-500 underline hover:text-gray-700"
                        >
                          {COPY.accounts.editButton}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisconnectTarget(conn)}
                          className="text-xs font-medium text-gray-500 underline hover:text-gray-700"
                        >
                          {COPY.accounts.disconnect}
                        </button>
                      </span>
                    }
                  />
                ));
              })}
              {manualAccounts.map((a) => (
                <AccountCard
                  key={a.id}
                  institutionName={a.institutionName}
                  accountName={a.nickname ?? a.name}
                  kind={a.kind}
                  mask={null}
                  balance={null}
                  balanceAvailable={null}
                  status="connected"
                  statusLabel={COPY.accounts.connectedStatus}
                  lastSyncedLabel={null}
                  ariaLabel={`${a.institutionName ?? a.name} ${a.kind} — manual account`}
                  action={
                    <span className="flex gap-3">
                      <button
                        type="button"
                        onClick={() => setEditTarget(editTargetForManual(a))}
                        className="text-xs font-medium text-gray-500 underline hover:text-gray-700"
                      >
                        {COPY.accounts.editButton}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCsvImportAccount(a)}
                        className="text-xs font-medium text-gray-500 underline hover:text-gray-700"
                      >
                        {COPY.manualAccount.importCta}
                      </button>
                    </span>
                  }
                />
              ))}
            </ul>
            {anyImporting ? (
              <p aria-live="polite" className="text-sm text-gray-500">
                {COPY.accounts.importingNote}
              </p>
            ) : syncing ? (
              <p aria-live="polite" className="text-sm text-gray-500">
                {COPY.accounts.syncing}
              </p>
            ) : null}
            <div className="flex max-w-xs flex-col gap-2">
              <Button
                variant="secondary"
                onClick={() => setConsentOpen(true)}
                loading={busy}
                loadingLabel={COPY.connect.preparing}
              >
                {COPY.accounts.addAnother}
              </Button>
              {manualAccountsEnabled ? (
                <Button variant="secondary" onClick={() => setManualFormOpen(true)}>
                  {COPY.manualAccount.addCta}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </section>

      {consentOpen ? (
        <ConsentDialog onConfirm={beginConnect} onCancel={() => setConsentOpen(false)} busy={busy} />
      ) : null}

      <ConfirmDialog
        open={disconnectTarget !== null}
        title={COPY.disconnectConfirm.title}
        body={COPY.disconnectConfirm.body}
        confirmLabel={COPY.disconnectConfirm.cta}
        cancelLabel={COPY.disconnectConfirm.cancel}
        onConfirm={confirmDisconnect}
        onCancel={() => setDisconnectTarget(null)}
      />

      {toast ? <Toast message={toast} /> : null}

      {manualFormOpen ? (
        <ManualAccountForm
          multiCurrencyEnabled={multiCurrencyEnabled}
          onSuccess={async () => {
            setManualFormOpen(false);
            setToast(COPY.manualAccount.success);
            await refresh();
          }}
          onCancel={() => setManualFormOpen(false)}
        />
      ) : null}

      {editTarget ? (
        <EditAccountModal
          account={editTarget}
          onSuccess={async () => {
            setEditTarget(null);
            setToast(COPY.editAccount.success);
            await refresh();
          }}
          onCancel={() => setEditTarget(null)}
        />
      ) : null}

      {csvImportAccount ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="csv-wizard-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCsvImportAccount(null);
          }}
        >
          <div className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg bg-white px-6 pb-6 pt-10 shadow-xl">
            <button
              type="button"
              onClick={() => setCsvImportAccount(null)}
              aria-label={COPY.csvWizard.closeLabel}
              className="absolute right-4 top-4 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-300"
            >
              <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
              </svg>
            </button>
            <CsvImportWizard
              accountId={csvImportAccount.id}
              accountCurrency={csvImportAccount.currency}
              onDone={async () => {
                setCsvImportAccount(null);
                await refresh();
              }}
              onCancel={() => setCsvImportAccount(null)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Explicit consent before the Plaid modal opens (the highest-trust screen).
// Custom (not ConfirmDialog) because it carries structured what/why/retention.
function ConsentDialog({
  onConfirm,
  onCancel,
  busy,
}: {
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="consent-title"
        className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl outline-none"
      >
        <h2 id="consent-title" className="text-lg font-semibold text-gray-900">
          {COPY.consent.title}
        </h2>
        <p className="mt-2 text-sm text-gray-600">{COPY.consent.body}</p>

        <dl className="mt-4 space-y-3 text-sm">
          <div>
            <dt className="font-medium text-gray-900">{COPY.consent.accessHeading}</dt>
            <dd className="mt-1">
              <ul className="list-disc space-y-0.5 pl-5 text-gray-600">
                <li>{COPY.consent.accessItem1}</li>
                <li>{COPY.consent.accessItem2}</li>
              </ul>
            </dd>
          </div>
          <div>
            <dt className="font-medium text-gray-900">{COPY.consent.whyHeading}</dt>
            <dd className="mt-1 text-gray-600">{COPY.consent.whyBody}</dd>
          </div>
          <div>
            <dt className="font-medium text-gray-900">{COPY.consent.retentionHeading}</dt>
            <dd className="mt-1 text-gray-600">{COPY.consent.retentionBody}</dd>
          </div>
        </dl>

        <div className="mt-6 flex gap-3">
          <Button onClick={onConfirm} loading={busy} loadingLabel={COPY.connect.preparing}>
            {COPY.consent.cta}
          </Button>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {COPY.consent.notNow}
          </Button>
        </div>
      </div>
    </div>
  );
}
