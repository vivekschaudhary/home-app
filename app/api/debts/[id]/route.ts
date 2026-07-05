import { getAal2UserId } from "@vc1023/passkey-2fa";
import { deleteDebtForUser, updateDebtForUser } from "@/app/lib/debts";

// WLT-28-C — per-debt update + delete. AAL2-gated, owner-scoped.
// PATCH: correct a debt's name, rate, term, or start date.
// DELETE: remove a confirmed debt. Does NOT re-surface the originating candidate badge.
export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!id || !UUID_RE.test(id)) return Response.json({ error: "invalid" }, { status: 400 });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "invalid" }, { status: 400 });

  const patch: { name?: string; principal?: number; annualRate?: number; termMonths?: number; startDate?: string } = {};
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
  if (typeof body.principal === "number" && body.principal > 0) patch.principal = body.principal;
  if (typeof body.annualRate === "number" && body.annualRate >= 0) patch.annualRate = body.annualRate;
  if (typeof body.termMonths === "number" && Number.isInteger(body.termMonths) && body.termMonths > 0) {
    patch.termMonths = body.termMonths;
  }
  if (typeof body.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.startDate)) {
    patch.startDate = body.startDate;
  }

  const result = await updateDebtForUser(userId, id, patch);
  if (!result.ok) return Response.json({ error: result.error === "invalid" ? "invalid" : "server" }, { status: result.error === "invalid" ? 400 : 502 });
  return Response.json({ debt: result.debt });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!id || !UUID_RE.test(id)) return Response.json({ error: "invalid" }, { status: 400 });

  const result = await deleteDebtForUser(userId, id);
  if (!result.ok) return Response.json({ error: "server" }, { status: 502 });
  return Response.json({ ok: true });
}
