import { requireAal2 } from "@vc1023/passkey-2fa";
import Link from "next/link";
import { COPY } from "@/app/lib/copy";
import { DebtForm } from "../DebtForm";

// WLT-28-B — "Add to Debt Tracker" landing page. Reached from the debt candidate
// badge in the transaction feed. Query params: `sourceFlagId`, `merchant`, `amount`.
// RSC pre-fills context; the actual create goes through the "use client" DebtForm.
export const dynamic = "force-dynamic";

const C = COPY.debts;

export default async function NewDebtPage({
  searchParams,
}: {
  searchParams: Promise<{ sourceFlagId?: string; merchant?: string; amount?: string }>;
}) {
  await requireAal2();
  const params = await searchParams;

  const sourceFlagId = params.sourceFlagId ?? null;
  const merchant = params.merchant ? decodeURIComponent(params.merchant) : null;
  const amount = params.amount ? parseFloat(decodeURIComponent(params.amount)) : null;
  const currencyLocked = process.env.MULTI_CURRENCY_DEBT_ENABLED !== "true";

  return (
    <div className="max-w-md">
      <div className="mb-4 flex items-center gap-3">
        <Link href="/debt" className="text-sm text-gray-500 hover:text-gray-700">
          ← Back
        </Link>
        <h1 className="text-xl font-semibold text-gray-900">{C.formTitleNew}</h1>
      </div>
      <DebtForm
        sourceFlagId={sourceFlagId}
        detectedMerchant={merchant}
        detectedAmount={amount && !Number.isNaN(amount) ? amount : null}
        currencyLocked={currencyLocked}
      />
    </div>
  );
}
