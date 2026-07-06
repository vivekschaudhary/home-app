import { getAal2UserId } from "@vc1023/passkey-2fa";
import { updateDebtForUser, deleteDebtForUser } from "@/app/lib/debts";

// WLT-28-4 — PATCH /api/debts/[id] + DELETE /api/debts/[id]. AAL2-gated + owner-
// scoped (RLS inside the lib). PATCH accepts partial corrections (name, principal,
// annualRate, termMonths, startDate) and returns the debt with recalculated
// outstandingBalance. DELETE removes the debt but does NOT re-surface the candidate
// badge (flag stays source='user').
export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;

  let body: {
    name?: unknown;
    principal?: unknown;
    annualRate?: unknown;
    termMonths?: unknown;
    startDate?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  const patch: {
    name?: string;
    principal?: number;
    annualRate?: number;
    termMonths?: number;
    startDate?: string;
  } = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return Response.json({ error: "validation", field: "name", message: "Name must be a non-empty string." }, { status: 400 });
    }
    patch.name = (body.name as string).trim();
  }
  if (body.principal !== undefined) {
    const v = Number(body.principal);
    if (!Number.isFinite(v) || v <= 0) {
      return Response.json({ error: "validation", field: "principal", message: "Principal must be a positive number." }, { status: 400 });
    }
    patch.principal = v;
  }
  if (body.annualRate !== undefined) {
    const v = Number(body.annualRate);
    if (!Number.isFinite(v) || v < 0) {
      return Response.json({ error: "validation", field: "annualRate", message: "Annual rate must be >= 0." }, { status: 400 });
    }
    patch.annualRate = v;
  }
  if (body.termMonths !== undefined) {
    const v = Number(body.termMonths);
    if (!Number.isInteger(v) || v <= 0) {
      return Response.json({ error: "validation", field: "termMonths", message: "Term must be a positive integer (months)." }, { status: 400 });
    }
    patch.termMonths = v;
  }
  if (body.startDate !== undefined) {
    if (typeof body.startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.startDate)) {
      return Response.json({ error: "validation", field: "startDate", message: "Start date must be YYYY-MM-DD." }, { status: 400 });
    }
    patch.startDate = body.startDate as string;
  }

  const result = await updateDebtForUser(userId, id, patch);
  if (!result.ok) {
    if (result.error === "not_found") return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json({ error: "save_failed" }, { status: 502 });
  }
  return Response.json({ debt: result.debt });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  try {
    await deleteDebtForUser(userId, id);
  } catch {
    return Response.json({ error: "save_failed" }, { status: 502 });
  }
  return Response.json({ ok: true });
}
