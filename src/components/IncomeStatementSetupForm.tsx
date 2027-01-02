"use client";

import { FormEvent, useState, useTransition } from "react";
import { setIncomeStatement, updateOpeningBalances } from "@/app/actions/financial-reports";
import { formatTTD, fromCents } from "@/lib/money";

export function IncomeStatementSetupForm({
  startMonthLabel,
  openingInventoryCents,
  mode = "create",
  setAtLabel,
  openingsUpdatedAtLabel,
  defaults,
}: {
  startMonthLabel: string;
  openingInventoryCents: number;
  mode?: "create" | "update";
  setAtLabel?: string | null;
  openingsUpdatedAtLabel?: string | null;
  defaults?: {
    cashOnHandCents: number;
    reserveCents: number;
    arCents: number;
    apCents: number;
    loanCents: number;
    vatCents: number;
  };
}) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(mode !== "update");
  const [pending, startTransition] = useTransition();
  const isUpdate = mode === "update";

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const form = e.currentTarget;
    const payload = {
      cashOnHand: Number(form.cashOnHand.value),
      reserveEscrow: Number(form.reserveEscrow.value),
      accountsReceivable: Number(form.accountsReceivable.value),
      accountsPayable: Number(form.accountsPayable.value),
      loanPrincipal: Number(form.loanPrincipal.value),
      vatPayable: Number(form.vatPayable.value),
    };
    startTransition(async () => {
      const result = isUpdate
        ? await updateOpeningBalances(payload)
        : await setIncomeStatement(payload);
      if (result.error) setError(result.error);
      else if (isUpdate) {
        setMessage("Opening balances updated on the ledger.");
        setOpen(false);
      }
    });
  }

  const cashDefault = fromCents(defaults?.cashOnHandCents ?? 0);
  const reserveDefault = fromCents(defaults?.reserveCents ?? 0);
  const arDefault = fromCents(defaults?.arCents ?? 0);
  const apDefault = fromCents(defaults?.apCents ?? 0);
  const loanDefault = fromCents(defaults?.loanCents ?? 0);
  const vatDefault = fromCents(defaults?.vatCents ?? 0);

  return (
    <form className="stack income-statement-setup" onSubmit={onSubmit}>
      <div className="financial-reports-nav" role="tablist" aria-label="Opening balances">
        <button
          type="button"
          role="tab"
          aria-selected={open}
          aria-expanded={open}
          className={open ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setOpen((v) => !v)}
        >
          {isUpdate ? "Update opening balances" : "Set income statement"}
        </button>
      </div>
      {setAtLabel ? (
        <p className="muted" style={{ margin: 0, fontSize: "0.82rem" }}>
          Income statement set {setAtLabel} (Trinidad time). Records entered at or before that
          moment, or dated in a previous month, stay as history and do not hit the current month.
        </p>
      ) : null}
      {isUpdate && openingsUpdatedAtLabel ? (
        <p className="muted" style={{ margin: 0, fontSize: "0.82rem" }}>
          Opening balances last saved {openingsUpdatedAtLabel} (Trinidad time).
        </p>
      ) : null}

      {open ? (
      <>
      <div>
        <h3 style={{ margin: "0 0 0.35rem" }}>
          {isUpdate ? "Opening balances" : "Set your income statement"}
        </h3>
        <p className="muted" style={{ margin: 0, fontSize: "0.88rem", maxWidth: "40rem" }}>
          {isUpdate ? (
            <>
              Update amounts as they stood on the <strong>1st of {startMonthLabel}</strong>. Cash
              is money already in the bank (including any loan proceeds already received). Loan
              principal is the amount still owed — it does not add cash again.
            </>
          ) : (
            <>
              Enter balances as they stand today. Books start from the{" "}
              <strong>1st of {startMonthLabel}</strong>. Cash includes money already received from
              a loan; enter remaining loan principal separately as a liability. Inventory already
              in the app becomes opening inventory.
            </>
          )}
        </p>
      </div>

      <div className="form-grid" style={{ maxWidth: "36rem" }}>
        <label className="field">
          Cash on hand (TT$)
          <input
            className="input"
            name="cashOnHand"
            type="number"
            step="0.01"
            min="0"
            required
            defaultValue={String(cashDefault)}
          />
        </label>
        <label className="field">
          Reserve / escrow (TT$)
          <input
            className="input"
            name="reserveEscrow"
            type="number"
            step="0.01"
            min="0"
            required
            defaultValue={String(reserveDefault)}
          />
        </label>
        <label className="field">
          Accounts receivable (TT$)
          <input
            className="input"
            name="accountsReceivable"
            type="number"
            step="0.01"
            min="0"
            defaultValue={String(arDefault)}
          />
        </label>
        <label className="field">
          Accounts payable (TT$)
          <input
            className="input"
            name="accountsPayable"
            type="number"
            step="0.01"
            min="0"
            defaultValue={String(apDefault)}
          />
        </label>
        <label className="field">
          Loan principal outstanding (TT$)
          <input
            className="input"
            name="loanPrincipal"
            type="number"
            step="0.01"
            min="0"
            defaultValue={String(loanDefault)}
          />
        </label>
        <label className="field">
          VAT / tax payable (TT$)
          <input
            className="input"
            name="vatPayable"
            type="number"
            step="0.01"
            min="0"
            defaultValue={String(vatDefault)}
          />
        </label>
      </div>

      <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
        Opening inventory (including stock logged from the 1st of this month):{" "}
        <strong>{formatTTD(openingInventoryCents)}</strong>
      </p>

      <div>
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Saving…" : isUpdate ? "Update opening balances" : "Set income statement"}
        </button>
      </div>
      </>
      ) : null}
      {error ? <p style={{ color: "var(--danger, #b91c1c)", margin: 0 }}>{error}</p> : null}
      {message ? <p className="muted" style={{ margin: 0 }}>{message}</p> : null}
    </form>
  );
}
