"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { voidInvoice } from "@/app/actions";

export function VoidInvoiceButton({
  invoiceId,
  number,
}: {
  invoiceId: string;
  number: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      className="btn btn-secondary"
      disabled={pending}
      onClick={() => {
        if (!confirm(`Void invoice ${number}? This reverses the ledger entry. Unpaid invoices only.`)) {
          return;
        }
        const fd = new FormData();
        fd.set("invoiceId", invoiceId);
        startTransition(async () => {
          try {
            await voidInvoice(fd);
            router.refresh();
          } catch (err) {
            alert(err instanceof Error ? err.message : "Could not void invoice");
          }
        });
      }}
    >
      {pending ? "Voiding…" : "Void"}
    </button>
  );
}
