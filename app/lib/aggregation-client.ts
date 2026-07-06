// Browser-side calls to the aggregation routes. Types are duplicated (not
// imported from @wealth/aggregation) so no server code leaks into the client bundle.

export interface AccountView {
  id: string;
  name: string;
  kind: string;
  mask: string | null;
  balanceCurrent: string | null;
  balanceAvailable: string | null;
  balanceUpdatedAt: string | null;
  nickname: string | null;
  holderName: string | null;
}

export interface ConnectionView {
  connectionId: string;
  provider: string;
  institutionName: string | null;
  healthStatus: string;
  lastSyncedAt: string | null;
  historySyncedAt: string | null;
  createdAt: string;
  accounts: AccountView[];
}

export interface ManualAccountView {
  id: string;
  name: string;
  kind: string;
  currency: string;
  institutionName: string | null;
  nickname: string | null;
  holderName: string | null;
}

export type AggError = "cancelled" | "institutionUnavailable" | "network" | "server";

export async function fetchManualAccounts(): Promise<ManualAccountView[]> {
  try {
    const res = await fetch("/api/accounts");
    if (!res.ok) return [];
    const data = (await res.json()) as { accounts?: ManualAccountView[] };
    return data.accounts ?? [];
  } catch {
    return [];
  }
}

export async function startLink(): Promise<
  { ok: true; clientToken: string } | { ok: false; error: AggError }
> {
  try {
    const res = await fetch("/api/aggregation/link/start", { method: "POST" });
    if (!res.ok) return { ok: false, error: "server" };
    const data = (await res.json()) as { clientToken?: string };
    if (!data.clientToken) return { ok: false, error: "server" };
    return { ok: true, clientToken: data.clientToken };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function completeLink(
  publicToken: string,
): Promise<{ ok: true; connectionId: string } | { ok: false; error: AggError }> {
  try {
    const res = await fetch("/api/aggregation/link/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicToken }),
    });
    if (!res.ok) return { ok: false, error: "server" };
    const data = (await res.json()) as { connectionId?: string };
    if (!data.connectionId) return { ok: false, error: "server" };
    return { ok: true, connectionId: data.connectionId };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function fetchConnections(): Promise<ConnectionView[]> {
  try {
    const res = await fetch("/api/aggregation/connections");
    if (!res.ok) return [];
    const data = (await res.json()) as { connections?: ConnectionView[] };
    return data.connections ?? [];
  } catch {
    return [];
  }
}

export async function triggerRefresh(): Promise<boolean> {
  try {
    const res = await fetch("/api/aggregation/connections/refresh", { method: "POST" });
    if (!res.ok) {
      console.error("[aggregation] triggerRefresh: non-OK response", res.status);
      return false;
    }
    const data = (await res.json()) as { triggered?: number };
    return (data.triggered ?? 0) > 0;
  } catch (err) {
    console.error("[aggregation] triggerRefresh: fetch failed", err);
    return false;
  }
}

export async function disconnectConnection(id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/aggregation/connections/${id}/disconnect`, { method: "POST" });
    return res.ok;
  } catch {
    return false;
  }
}

export async function updateAccount(
  id: string,
  patch: { nickname: string | null; holderName: string | null },
): Promise<boolean> {
  try {
    const res = await fetch(`/api/accounts/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    return res.ok;
  } catch {
    return false;
  }
}
