"use client";

import { useEffect, useRef, useState } from "react";
import { COPY } from "@/app/lib/copy";

const C = COPY.editAccount;

interface EditTarget {
  id: string;
  displayName: string;
  nickname: string | null;
  holderName: string | null;
}

export function EditAccountModal({
  account,
  onSuccess,
  onCancel,
}: {
  account: EditTarget;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [nickname, setNickname] = useState(account.nickname ?? "");
  const [holderName, setHolderName] = useState(account.holderName ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstInputRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nickname: nickname.trim() || null,
          holderName: holderName.trim() || null,
        }),
      });
      if (!res.ok) {
        setError(C.errorNetwork);
        return;
      }
      setSuccess(true);
      setTimeout(() => onSuccess(), 800);
    } catch {
      setError(C.errorNetwork);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
        {success ? (
          <div role="status" aria-live="polite" className="rounded-md border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
            {C.success}
          </div>
        ) : (
          <>
            <h2 id="edit-account-modal-title" className="text-lg font-semibold text-gray-900">
              {C.title}
            </h2>
            <p className="mt-1 text-sm text-gray-500">{account.displayName}</p>

            {error ? (
              <div role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
              {/* Nickname */}
              <div>
                <label htmlFor="edit-nickname" className="block text-sm font-medium text-gray-700">
                  {C.nicknameLabel} <span className="font-normal text-gray-400">{C.nicknameOptional}</span>
                </label>
                <input
                  ref={firstInputRef}
                  id="edit-nickname"
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder={C.nicknamePlaceholder}
                  className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {/* Account holder */}
              <div>
                <label htmlFor="edit-holder-name" className="block text-sm font-medium text-gray-700">
                  {C.holderNameLabel} <span className="font-normal text-gray-400">{C.holderNameOptional}</span>
                </label>
                <input
                  id="edit-holder-name"
                  type="text"
                  value={holderName}
                  onChange={(e) => setHolderName(e.target.value)}
                  placeholder={C.holderNamePlaceholder}
                  className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loading ? C.submitCtaLoading : C.submitCta}
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  disabled={loading}
                  className="flex-1 rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-300 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {C.cancelCta}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

export type { EditTarget };
