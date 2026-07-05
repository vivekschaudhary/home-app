// WLT-28-B/C — browser-side calls to the debt routes. try/catch, discriminated
// returns, no thrown exceptions (the subscriptions-client.ts pattern).

import type { DebtDTO } from "@wealth/core";
export type { DebtDTO };

export type DebtError = "invalid" | "server" | "network" | "currency_not_supported";

/** List the user's confirmed debts with calculated outstanding balances. */
export async function fetchDebts(): Promise<{ ok: true; debts: DebtDTO[] } | { ok: false }> {
  try {
    const res = await fetch("/api/debts", { headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false };
    return { ok: true, ...(await res.json()) as { debts: DebtDTO[] } };
  } catch {
    return { ok: false };
  }
}

export interface CreateDebtInput {
  name: string;
  principal: number;
  annualRate: number;
  termMonths: number;
  startDate: string;
  currency?: string;
  sourceFlagId?: string | null;
}

/** Create a confirmed debt (manual or from a candidate). */
export async function createDebt(input: CreateDebtInput): Promise<{ ok: true; debt: DebtDTO } | { ok: false; error: DebtError }> {
  try {
    const res = await fetch("/api/debts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: input.name,
        principal: input.principal,
        annualRate: input.annualRate,
        termMonths: input.termMonths,
        startDate: input.startDate,
        currency: input.currency ?? "USD",
        sourceFlagId: input.sourceFlagId ?? null,
      }),
    });
    if (res.status === 422) {
      const json = (await res.json()) as { error?: string };
      return { ok: false, error: json.error === "currency_not_supported" ? "currency_not_supported" : "invalid" };
    }
    if (!res.ok) return { ok: false, error: res.status === 400 ? "invalid" : "server" };
    const json = (await res.json()) as { debt: DebtDTO };
    return { ok: true, debt: json.debt };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Update a debt (partial — corrects name, principal, rate, term, start date). */
export async function updateDebt(
  id: string,
  patch: { name?: string; principal?: number; annualRate?: number; termMonths?: number; startDate?: string },
): Promise<{ ok: true; debt: DebtDTO } | { ok: false; error: DebtError }> {
  try {
    const res = await fetch(`/api/debts/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return { ok: false, error: res.status === 400 ? "invalid" : "server" };
    const json = (await res.json()) as { debt: DebtDTO };
    return { ok: true, debt: json.debt };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Delete a debt. */
export async function deleteDebt(id: string): Promise<{ ok: true } | { ok: false; error: DebtError }> {
  try {
    const res = await fetch(`/api/debts/${id}`, { method: "DELETE" });
    if (!res.ok) return { ok: false, error: "server" };
    return { ok: true };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Dismiss a debt candidate badge from the transaction feed. */
export async function dismissDebtCandidate(dedupKey: string): Promise<{ ok: true } | { ok: false; error: DebtError }> {
  try {
    const res = await fetch("/api/transactions/debt-candidate/dismiss", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dedupKey }),
    });
    if (!res.ok) return { ok: false, error: res.status === 400 ? "invalid" : "server" };
    return { ok: true };
  } catch {
    return { ok: false, error: "network" };
  }
}
