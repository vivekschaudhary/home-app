import { getAal2UserId } from "@vc1023/passkey-2fa";
import { dismissDebtCandidateForUser } from "@/app/lib/debts";

// WLT-28-4 — POST /api/transactions/debt-candidate/dismiss. AAL2-gated. Sets
// dismissed_at on the transaction_flags row for the given dedupKey so the debt
// candidate badge no longer appears and the detection job won't re-add it
// (ON CONFLICT DO NOTHING skips dismissed rows).
export const runtime = "nodejs";

export async function POST(req: Request) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  let body: { dedupKey?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  if (typeof body.dedupKey !== "string" || !body.dedupKey) {
    return Response.json({ error: "invalid", field: "dedupKey", message: "dedupKey is required." }, { status: 400 });
  }

  try {
    await dismissDebtCandidateForUser(userId, body.dedupKey);
  } catch {
    return Response.json({ error: "save_failed" }, { status: 502 });
  }
  return Response.json({ ok: true });
}
