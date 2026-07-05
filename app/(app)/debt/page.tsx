import { requireAal2 } from "@vc1023/passkey-2fa";
import { FUNNEL_EVENTS } from "@wealth/core";
import { emitFunnel } from "@wealth/db/emit";
import { readDebtsView } from "@/app/lib/debts";
import { COPY } from "@/app/lib/copy";
import { DebtClient } from "./DebtClient";

// WLT-28-C — Debt Tracker page. Mounted live into the shell (nav flips to 'live').
// Reconcile-on-load (force-dynamic) — never stale props (#36). Reads confirmed debts
// server-side with calculated outstanding balances, emits the tracker-viewed event,
// then passes the initial list to the client component for interactive edits.
export const dynamic = "force-dynamic";

const C = COPY.debts;

export default async function DebtPage() {
  const userId = await requireAal2();
  await emitFunnel(FUNNEL_EVENTS.DEBT_TRACKER_VIEWED, userId, {});

  let debts: Awaited<ReturnType<typeof readDebtsView>>;
  try {
    debts = await readDebtsView(userId);
  } catch {
    debts = [];
  }

  const currencyLocked = process.env.MULTI_CURRENCY_DEBT_ENABLED !== "true";

  return (
    <div>
      <h1 className="text-xl font-semibold text-gray-900">{C.title}</h1>
      <p className="mt-1 text-sm text-gray-600">{C.subtitle}</p>
      <DebtClient initial={debts} currencyLocked={currencyLocked} />
    </div>
  );
}
