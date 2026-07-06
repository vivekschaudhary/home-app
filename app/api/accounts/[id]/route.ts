// PATCH /api/accounts/[id] — update nickname and holder_name on any financial
// account owned by the authenticated user (Plaid or manual). AAL2-gated.

import { createServiceSupabase, getAal2UserId } from "@vc1023/passkey-2fa";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getAal2UserId();
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id: accountId } = await params;
  if (!UUID_RE.test(accountId)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  let body: { nickname?: unknown; holderName?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  // Only include fields that were explicitly sent — absent fields must not be written as NULL.
  const updates: { nickname?: string | null; holder_name?: string | null } = {};
  if ("nickname" in body) {
    updates.nickname = typeof body.nickname === "string" ? body.nickname.trim() || null : null;
  }
  if ("holderName" in body) {
    updates.holder_name = typeof body.holderName === "string" ? body.holderName.trim() || null : null;
  }
  if (Object.keys(updates).length === 0) return Response.json({ ok: true });

  const svc = createServiceSupabase();

  const { data: account } = await svc
    .from("financial_accounts")
    .select("id, user_id")
    .eq("id", accountId)
    .is("deleted_at", null)
    .maybeSingle();

  if (!account) return Response.json({ error: "not_found" }, { status: 404 });
  const acct = account as { id: string; user_id: string };
  if (acct.user_id !== userId) return Response.json({ error: "not_found" }, { status: 404 });

  const { error } = await svc
    .from("financial_accounts")
    .update(updates)
    .eq("id", accountId)
    .eq("user_id", userId);

  if (error) {
    console.error("[PATCH /api/accounts/[id]] update failed:", error.message);
    return Response.json({ error: "server_error" }, { status: 500 });
  }

  return Response.json({ ok: true });
}
