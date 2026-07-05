import { getAal2UserId } from "@vc1023/passkey-2fa";
import { FUNNEL_EVENTS } from "@wealth/core";
import { emitFunnel } from "@wealth/db/emit";
import { createDebtForUser, readDebtsView } from "@/app/lib/debts";

// WLT-28-C — Debt Tracker API. AAL2-gated, owner-scoped (RLS inside the lib).
// GET: list user's confirmed debts with server-computed outstandingBalance.
// POST: create a debt — manual (no sourceFlagId) or from a detected candidate.
//   If sourceFlagId provided: validates the active auto-debt flag, creates the row,
//   and accepts the flag (flip source='user') to clear the transaction-feed badge.
export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET() {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  await emitFunnel(FUNNEL_EVENTS.DEBT_TRACKER_VIEWED, userId, {});

  try {
    const debts = await readDebtsView(userId);
    return Response.json({ debts });
  } catch {
    return Response.json({ error: "server" }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as {
    name?: unknown;
    principal?: unknown;
    annualRate?: unknown;
    termMonths?: unknown;
    startDate?: unknown;
    currency?: unknown;
    sourceFlagId?: unknown;
  } | null;

  if (
    !body ||
    typeof body.name !== "string" ||
    !body.name.trim() ||
    typeof body.principal !== "number" ||
    body.principal <= 0 ||
    typeof body.annualRate !== "number" ||
    body.annualRate < 0 ||
    typeof body.termMonths !== "number" ||
    !Number.isInteger(body.termMonths) ||
    body.termMonths <= 0 ||
    typeof body.startDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.startDate)
  ) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : "USD";

  // MULTI_CURRENCY_DEBT_ENABLED gate: reject non-USD when flag is off.
  if (currency !== "USD" && process.env.MULTI_CURRENCY_DEBT_ENABLED !== "true") {
    return Response.json({ error: "currency_not_supported" }, { status: 422 });
  }

  const sourceFlagId =
    typeof body.sourceFlagId === "string" && UUID_RE.test(body.sourceFlagId)
      ? body.sourceFlagId
      : null;

  const result = await createDebtForUser(userId, {
    name: body.name.trim(),
    principal: body.principal,
    annualRate: body.annualRate,
    termMonths: body.termMonths,
    startDate: body.startDate,
    currency,
    sourceFlagId,
  });

  if (!result.ok) {
    if (result.error === "flag_not_found") return Response.json({ error: "invalid" }, { status: 422 });
    if (result.error === "invalid") return Response.json({ error: "invalid" }, { status: 400 });
    return Response.json({ error: "server" }, { status: 502 });
  }
  return Response.json({ debt: result.debt }, { status: 201 });
}
