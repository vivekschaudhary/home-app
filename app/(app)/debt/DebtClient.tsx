"use client";

// WLT-28-C — Debt Tracker client component. Manages the list of confirmed debts:
// add, edit, delete. Reads the initial list from the RSC (server-rendered for speed)
// and keeps it consistent after writes via local state updates.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { COPY } from "@/app/lib/copy";
import { type DebtDTO, deleteDebt } from "@/app/lib/debts-client";
import { DebtForm } from "./DebtForm";

const C = COPY.debts;
const A = COPY.debtsA11y;

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}

function money(n: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

export function DebtClient({
  initial,
  currencyLocked,
}: {
  initial: DebtDTO[];
  currencyLocked: boolean;
}) {
  const [debts, setDebts] = useState<DebtDTO[]>(initial);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // One-time BNPL limitation banner (localStorage — not persisted across devices;
  // acceptable for MVP per architecture open question).
  useEffect(() => {
    try {
      if (localStorage.getItem("wlt28-bnpl-banner-dismissed") === "1") setBannerDismissed(true);
    } catch { /* ignore */ }
  }, []);

  function dismissBanner() {
    setBannerDismissed(true);
    try { localStorage.setItem("wlt28-bnpl-banner-dismissed", "1"); } catch { /* ignore */ }
  }

  function showToast(msg: string) {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    setDeleteError(null);
    const res = await deleteDebt(id);
    setDeletingId(null);
    if (!res.ok) {
      setDeleteError(C.errorServer);
      return;
    }
    setDebts((ds) => ds.filter((d) => d.id !== id));
    showToast(C.deletedToast);
  }

  function handleSaved(debt: DebtDTO) {
    if (editingId) {
      setDebts((ds) => ds.map((d) => (d.id === debt.id ? debt : d)));
      setEditingId(null);
    } else {
      setDebts((ds) => [debt, ...ds]);
      setAdding(false);
    }
    showToast(C.savedToast);
  }

  return (
    <div className="mt-6">
      {/* BNPL onboarding banner */}
      {!bannerDismissed && (
        <div className="mb-4 flex items-start gap-3 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="flex-1">{C.bnplBannerBody}</span>
          <button
            type="button"
            onClick={dismissBanner}
            aria-label={A.bannerDismiss}
            className="shrink-0 text-amber-600 hover:text-amber-800 underline text-xs"
          >
            {C.bnplBannerDismiss}
          </button>
        </div>
      )}

      {/* "Add manually" CTA or collapse-trigger */}
      {!adding && !editingId && (
        <div className="mb-6">
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white"
          >
            {C.addManualCta}
          </button>
        </div>
      )}

      {/* Add form */}
      {adding && (
        <div className="mb-6 rounded-md border border-gray-200 bg-white px-5 py-4">
          <h2 className="mb-4 text-base font-semibold text-gray-900">{C.formTitleNew}</h2>
          <DebtForm
            currencyLocked={currencyLocked}
            onSaved={handleSaved}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}

      {/* Debt list */}
      {debts.length === 0 && !adding ? (
        <div className="rounded-md border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
          <h2 className="text-base font-semibold text-gray-900">{C.emptyTitle}</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-gray-600">{C.emptyBody}</p>
          <Link
            href="/transactions"
            className="mt-5 inline-block rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700"
          >
            {C.emptyTransactionsCta}
          </Link>
        </div>
      ) : (
        <ul aria-label={A.list} className="space-y-3">
          {debts.map((d) => (
            <li
              key={d.id}
              aria-label={fill(A.rowA11y, {
                name: d.name,
                outstanding: money(d.outstandingBalance, d.currency),
              })}
              className="rounded-md border border-gray-200 bg-white px-5 py-4"
            >
              {editingId === d.id ? (
                <>
                  <h2 className="mb-4 text-base font-semibold text-gray-900">{C.formTitleEdit}</h2>
                  <DebtForm
                    existing={d}
                    currencyLocked={currencyLocked}
                    onSaved={handleSaved}
                    onCancel={() => setEditingId(null)}
                  />
                </>
              ) : (
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-medium text-gray-900">{d.name}</p>
                    <p className="mt-0.5 text-sm text-gray-600">
                      {C.outstandingLabel}:{" "}
                      <span className="font-semibold text-gray-900">
                        {money(d.outstandingBalance, d.currency)}
                      </span>
                    </p>
                    <p className="mt-0.5 text-xs text-gray-400">{C.outstandingNote}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingId(d.id)}
                      aria-label={fill(A.editA11y, { name: d.name })}
                      className="rounded px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(d.id)}
                      disabled={deletingId === d.id}
                      aria-label={fill(A.deleteA11y, { name: d.name })}
                      className="rounded px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                    >
                      {deletingId === d.id ? "Removing…" : C.deleteCta}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {deleteError && (
        <p role="alert" className="mt-3 text-sm text-red-600">{deleteError}</p>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-md bg-gray-900 px-4 py-2 text-sm text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
