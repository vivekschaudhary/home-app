import { getAal2UserId } from "@vc1023/passkey-2fa";
import { readDebtsForUser, createDebtForUser } from "@/app/lib/debts";

// WLT-28-4 — GET /api/debts + POST /api/debts. AAL2-gated + owner-scoped (RLS
// session inside the lib). GET returns all debts with calculated outstandingBalance.
// POST creates a debt, either manually (no sourceFlagId) or from a detected candidate
// (sourceFlagId triggers the atomic accept_debt_candidate RPC).
export const runtime = "nodejs";

export async function GET() {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const debts = await readDebtsForUser(userId);
  return Response.json({ debts });
}

export async function POST(req: Request) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  let body: {
    name?: unknown;
    principal?: unknown;
    annualRate?: unknown;
    termMonths?: unknown;
    startDate?: unknown;
    currency?: unknown;
    sourceFlagId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  // Required field validation
  if (typeof body.name !== "string" || !body.name.trim()) {
    return Response.json({ error: "validation", field: "name", message: "Name is required." }, { status: 400 });
  }
  const principal = Number(body.principal);
  if (!Number.isFinite(principal) || principal <= 0) {
    return Response.json({ error: "validation", field: "principal", message: "Principal must be a positive number." }, { status: 400 });
  }
  const annualRate = Number(body.annualRate ?? 0);
  if (!Number.isFinite(annualRate) || annualRate < 0) {
    return Response.json({ error: "validation", field: "annualRate", message: "Annual rate must be >= 0." }, { status: 400 });
  }
  const termMonths = Number(body.termMonths);
  if (!Number.isInteger(termMonths) || termMonths <= 0) {
    return Response.json({ error: "validation", field: "termMonths", message: "Term must be a positive integer (months)." }, { status: 400 });
  }
  if (typeof body.startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.startDate)) {
    return Response.json({ error: "validation", field: "startDate", message: "Start date must be YYYY-MM-DD." }, { status: 400 });
  }

  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : "USD";
  const MULTI_CURRENCY_DEBT_ENABLED = process.env.MULTI_CURRENCY_DEBT_ENABLED === "true";
  if (currency !== "USD" && !MULTI_CURRENCY_DEBT_ENABLED) {
    return Response.json({ error: "MULTI_CURRENCY_DISABLED", message: "Only USD debts are supported right now." }, { status: 422 });
  }

  const sourceFlagId = typeof body.sourceFlagId === "string" && body.sourceFlagId ? body.sourceFlagId : null;

  const result = await createDebtForUser(userId, {
    name: (body.name as string).trim(),
    principal,
    annualRate,
    termMonths,
    startDate: body.startDate as string,
    currency,
    sourceFlagId,
  });

  if (!result.ok) {
    if (result.error === "INVALID_SOURCE_FLAG") {
      return Response.json({ error: "INVALID_SOURCE_FLAG" }, { status: 422 });
    }
    return Response.json({ error: "save_failed" }, { status: 502 });
  }
  return Response.json({ debt: result.debt });
}
