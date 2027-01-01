"use client";

import { recordOwnerCapital } from "@/app/actions";
import { appTodayIsoDate } from "@/lib/timezone";
import { OUTGOING_PAYMENT_METHODS } from "@/lib/constants";

export function OwnerCapitalForm() {
  return (
    <form action={recordOwnerCapital} className="form-grid">
      <p className="muted full" style={{ margin: 0, fontSize: "0.85rem" }}>
        Owner money put into the business: cash goes up and owner&apos;s equity goes up. This is
        not a loan, not sales, and not a customer receipt. Owner drawings are the opposite and stay
        on outgoing payments.
      </p>
      <label className="field">
        Amount (TT$)
        <input name="amount" type="number" step="0.01" min="0.01" required />
      </label>
      <label className="field">
        Method
        <select name="method" defaultValue="BANK">
          {OUTGOING_PAYMENT_METHODS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Date
        <input name="paidAt" type="date" defaultValue={appTodayIsoDate()} />
      </label>
      <label className="field full">
        Notes
        <input name="notes" placeholder="Optional" />
      </label>
      <div className="full">
        <button className="btn btn-primary" type="submit">
          Record owner capital
        </button>
      </div>
    </form>
  );
}
