import { getAal2UserId } from "@vc1023/passkey-2fa";
import { dismissDebtCandidateForUser } from "@/app/lib/debts";

// WLT-28-B — dismiss a debt candidate badge from the transaction feed. AAL2-gated.
// POST { dedupKey } → sets dismissed_at on the transaction_flags row so the badge
// does not re-appear, and the detector's ON CONFLICT DO NOTHING skips it on
// subsequent runs (the unique constraint is the idempotency guarantee).
export const runtime = "nodejs";

export async function POST(req: Request) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { dedupKey?: unknown } | null;
  if (!body || typeof body.dedupKey !== "string" || !body.dedupKey) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const result = await dismissDebtCandidateForUser(userId, body.dedupKey);
  if (!result.ok) return Response.json({ error: result.error === "invalid" ? "invalid" : "server" }, { status: result.error === "invalid" ? 400 : 502 });
  return Response.json({ ok: true });
}
