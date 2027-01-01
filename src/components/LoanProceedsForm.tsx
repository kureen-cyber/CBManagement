"use client";

import { useState } from "react";
import { recordLoanProceeds } from "@/app/actions";
import { appTodayIsoDate } from "@/lib/timezone";
import { OUTGOING_PAYMENT_METHODS } from "@/lib/constants";

export type LoanOption = {
  id: string;
  lender: string;
  agreementRef: string | null;
  remainingCents: number;
  maturityDate: string | null;
};

export function LoanProceedsForm({ loans }: { loans: LoanOption[] }) {
  const [loanId, setLoanId] = useState(loans.length ? loans[0]!.id : "new");
  const isNew = loanId === "new";

  return (
    <form action={recordLoanProceeds} className="form-grid">
      <p className="muted full" style={{ margin: 0, fontSize: "0.85rem" }}>
        Money borrowed into the business. Cash goes up and loans payable goes up. Not sales, not a
        customer receipt. If the bank withholds interest or fees, enter principal borrowed and the
        lower cash received — the difference posts as interest expense.
      </p>
      <label className="field full">
        Loan
        <select
          name="loanId"
          value={isNew ? "" : loanId}
          onChange={(e) => setLoanId(e.target.value || "new")}
        >
          <option value="">New loan</option>
          {loans.map((loan) => (
            <option key={loan.id} value={loan.id}>
              {loan.lender}
              {loan.agreementRef ? ` · ${loan.agreementRef}` : ""}
            </option>
          ))}
        </select>
      </label>
      {isNew ? (
        <>
          <label className="field">
            Lender
            <input name="lender" placeholder="Bank or lender name" required />
          </label>
          <label className="field">
            Agreement / account #
            <input name="agreementRef" placeholder="Optional" />
          </label>
          <label className="field">
            Maturity date
            <input name="maturityDate" type="date" />
          </label>
        </>
      ) : null}
      <label className="field">
        Principal borrowed (TT$)
        <input name="principal" type="number" step="0.01" min="0.01" required />
      </label>
      <label className="field">
        Cash received (TT$)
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
          Record loan proceeds
        </button>
      </div>
    </form>
  );
}
