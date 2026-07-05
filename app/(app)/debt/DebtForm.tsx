"use client";

// WLT-28-C — Debt form component. Used for both manual "Add a debt" and
// "Add to Debt Tracker" from a detected candidate. Calls fetch('/api/debts')
// per the client-server boundary rule (cannot import @wealth/db from a "use client"
// component). The sourceFlagId prop pre-fills context from a detected transaction.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { COPY } from "@/app/lib/copy";
import { createDebt, updateDebt, type DebtDTO } from "@/app/lib/debts-client";

const C = COPY.debts;

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}

export interface DebtFormProps {
  /** When set, this is an edit — pre-fills fields and sends a PATCH instead of POST. */
  existing?: DebtDTO;
  /** When set, this is a candidate-prefill — the source flag id to accept on submit. */
  sourceFlagId?: string | null;
  /** Detected transaction merchant name (candidate pre-fill context). */
  detectedMerchant?: string | null;
  /** Detected transaction amount (candidate pre-fill context, display only). */
  detectedAmount?: number | null;
  /** Currency picker disabled when MULTI_CURRENCY_DEBT_ENABLED is off. */
  currencyLocked?: boolean;
  onSaved?: (debt: DebtDTO) => void;
  onCancel?: () => void;
}

export function DebtForm({
  existing,
  sourceFlagId,
  detectedMerchant,
  detectedAmount,
  currencyLocked = true,
  onSaved,
  onCancel,
}: DebtFormProps) {
  const router = useRouter();
  const isEdit = !!existing;

  const [name, setName] = useState(existing?.name ?? detectedMerchant ?? "");
  const [principal, setPrincipal] = useState(existing ? String(existing.principal) : "");
  const [annualRate, setAnnualRate] = useState(existing ? String(existing.annualRate * 100) : "0");
  const [termMonths, setTermMonths] = useState(existing ? String(existing.termMonths) : "");
  const [startDate, setStartDate] = useState(existing?.startDate ?? "");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  function validate(): boolean {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = C.errorNameRequired;
    const p = parseFloat(principal);
    if (!principal || Number.isNaN(p) || p <= 0) e.principal = C.errorInvalidAmount;
    const r = parseFloat(annualRate);
    if (annualRate === "" || Number.isNaN(r) || r < 0) e.annualRate = C.errorInvalidRate;
    const t = parseInt(termMonths, 10);
    if (!termMonths || Number.isNaN(t) || t <= 0) e.termMonths = C.errorInvalidTerm;
    if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) e.startDate = C.errorStartDate;
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    setSaving(true);
    setServerError(null);

    const principalVal = parseFloat(principal);
    const annualRateVal = parseFloat(annualRate) / 100; // form shows %, API expects decimal
    const termMonthsVal = parseInt(termMonths, 10);

    let result;
    if (isEdit && existing) {
      result = await updateDebt(existing.id, {
        name: name.trim(),
        principal: principalVal,
        annualRate: annualRateVal,
        termMonths: termMonthsVal,
        startDate,
      });
    } else {
      result = await createDebt({
        name: name.trim(),
        principal: principalVal,
        annualRate: annualRateVal,
        termMonths: termMonthsVal,
        startDate,
        currency: "USD",
        sourceFlagId: sourceFlagId ?? null,
      });
    }

    setSaving(false);

    if (!result.ok) {
      setServerError(
        result.error === "network" ? C.errorNetwork
        : result.error === "invalid" ? C.errorServer
        : C.errorServer,
      );
      return;
    }

    if (onSaved) {
      onSaved(result.debt);
    } else {
      router.push("/debt");
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
      {/* Candidate context line */}
      {detectedMerchant && detectedAmount != null && (
        <p className="rounded-md bg-orange-50 px-3 py-2 text-sm text-orange-800">
          {fill(C.sourceFlagNote, {
            amount: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(detectedAmount),
            merchant: detectedMerchant,
          })}
        </p>
      )}

      <div>
        <label htmlFor="debt-name" className="block text-sm font-medium text-gray-700">
          {C.nameLabel}
        </label>
        <input
          id="debt-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={C.namePlaceholder}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none"
          aria-describedby={errors.name ? "debt-name-error" : undefined}
        />
        {errors.name && <p id="debt-name-error" role="alert" className="mt-1 text-xs text-red-600">{errors.name}</p>}
      </div>

      <div>
        <label htmlFor="debt-principal" className="block text-sm font-medium text-gray-700">
          {C.principalLabel}
        </label>
        <input
          id="debt-principal"
          type="number"
          min="0.01"
          step="0.01"
          value={principal}
          onChange={(e) => setPrincipal(e.target.value)}
          placeholder={C.principalPlaceholder}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none"
          aria-describedby={errors.principal ? "debt-principal-error" : undefined}
        />
        {errors.principal && <p id="debt-principal-error" role="alert" className="mt-1 text-xs text-red-600">{errors.principal}</p>}
      </div>

      <div>
        <label htmlFor="debt-rate" className="block text-sm font-medium text-gray-700">
          {C.annualRateLabel}
        </label>
        <p className="text-xs text-gray-500">{C.annualRateHint}</p>
        <input
          id="debt-rate"
          type="number"
          min="0"
          max="100"
          step="0.01"
          value={annualRate}
          onChange={(e) => setAnnualRate(e.target.value)}
          placeholder={C.annualRatePlaceholder}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none"
          aria-describedby={errors.annualRate ? "debt-rate-error" : undefined}
        />
        {errors.annualRate && <p id="debt-rate-error" role="alert" className="mt-1 text-xs text-red-600">{errors.annualRate}</p>}
      </div>

      <div>
        <label htmlFor="debt-term" className="block text-sm font-medium text-gray-700">
          {C.termMonthsLabel}
        </label>
        <input
          id="debt-term"
          type="number"
          min="1"
          step="1"
          value={termMonths}
          onChange={(e) => setTermMonths(e.target.value)}
          placeholder={C.termMonthsPlaceholder}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none"
          aria-describedby={errors.termMonths ? "debt-term-error" : undefined}
        />
        {errors.termMonths && <p id="debt-term-error" role="alert" className="mt-1 text-xs text-red-600">{errors.termMonths}</p>}
      </div>

      <div>
        <label htmlFor="debt-start" className="block text-sm font-medium text-gray-700">
          {C.startDateLabel}
        </label>
        <input
          id="debt-start"
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none"
          aria-describedby={errors.startDate ? "debt-start-error" : undefined}
        />
        {errors.startDate && <p id="debt-start-error" role="alert" className="mt-1 text-xs text-red-600">{errors.startDate}</p>}
      </div>

      <div>
        <label htmlFor="debt-currency" className="block text-sm font-medium text-gray-700">
          {C.currencyLabel}
        </label>
        <input
          id="debt-currency"
          type="text"
          value="USD"
          readOnly
          disabled={currencyLocked}
          className="mt-1 block w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-500"
          aria-label={currencyLocked ? C.currencyLocked : C.currencyLabel}
        />
        {currencyLocked && <p className="mt-0.5 text-xs text-gray-500">{C.currencyLocked}</p>}
      </div>

      {serverError && (
        <p role="alert" className="text-sm text-red-600">{serverError}</p>
      )}

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          {saving ? C.savingCta : C.saveCta}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 disabled:opacity-60"
          >
            {C.cancelCta}
          </button>
        )}
      </div>
    </form>
  );
}
