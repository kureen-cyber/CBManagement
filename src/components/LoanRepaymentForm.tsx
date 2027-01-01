"use client";

import { recordLoanRepayment } from "@/app/actions";
import { appTodayIsoDate } from "@/lib/timezone";
import { OUTGOING_PAYMENT_METHODS } from "@/lib/constants";
import { formatTTD } from "@/lib/money";
import type { LoanOption } from "@/components/LoanProceedsForm";

export function LoanRepaymentForm({ loans }: { loans: LoanOption[] }) {
  if (loans.length === 0) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        Record loan proceeds first, or set an opening loan on the books, then repay against that
        loan. Split the cash paid into principal (reduces loans payable) and interest (expense).
      </p>
    );
  }

  return (
    <form action={recordLoanRepayment} className="form-grid">
      <p className="muted full" style={{ margin: 0, fontSize: "0.85rem" }}>
        Cash out against a loan on the register. Principal reduces loans payable. Interest is
        expense — it does not reduce the loan balance.
      </p>
      <label className="field full">
        Loan
        <select name="loanId" required defaultValue={loans[0]!.id}>
          {loans.map((loan) => (
            <option key={loan.id} value={loan.id}>
              {loan.lender}
              {loan.agreementRef ? ` · ${loan.agreementRef}` : ""} — remaining {formatTTD(loan.remainingCents)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Amount paid (TT$)
        <input name="amount" type="number" step="0.01" min="0.01" required />
      </label>
      <label className="field">
        Of which interest (TT$)
        <input name="interest" type="number" step="0.01" min="0" defaultValue="0" />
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
          Record loan repayment
        </button>
      </div>
    </form>
  );
}
