"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { SalaryPaymentForm } from "@/components/SalaryPaymentForm";
import { PaymentForm } from "@/components/PaymentForm";
import { ExpensesClient } from "@/components/ExpensesClient";
import { LoanProceedsForm, type LoanOption } from "@/components/LoanProceedsForm";
import { LoanRepaymentForm } from "@/components/LoanRepaymentForm";
import { OwnerCapitalForm } from "@/components/OwnerCapitalForm";
import { Panel } from "@/components/ui";
import { formatTTD } from "@/lib/money";
import { formatAppDate } from "@/lib/timezone";
import {
  incomingPaymentType,
  isIncomingPayment,
  isLoanProceedsPayment,
  isLoanRegisterPayment,
  isLoanRepaymentPayment,
  isOutgoingPayment,
  isOwnerCapitalPayment,
  outgoingPaymentType,
} from "@/lib/payment-direction";

type InvoiceOption = {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  amountDue: number;
};

type SaleOption = {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  amountDue: number;
};

export type PaymentRow = {
  id: string;
  paidAt: string;
  amount: number;
  method: string;
  kind: string | null;
  notes: string | null;
  reference: string | null;
  employeeId: string | null;
  supplierId: string | null;
  customerId: string | null;
  invoiceId: string | null;
  saleId: string | null;
  payee: string;
  employeeSystemRole: string | null;
  customerName: string | null;
  invoiceNumber: string | null;
  saleNumber: string | null;
};

type ExpenseRow = {
  id: string;
  date: string;
  category: string;
  description: string | null;
  amount: number;
  jobNumber: string | null;
  jobId: string | null;
  supplierId: string | null;
  supplierName: string | null;
  paid: boolean;
  paymentMethod: string;
  paymentId: string | null;
  receiptData: string | null;
};

type Direction = "incoming" | "outgoing" | "loan" | "equity";
type AddModal = "incoming" | "salary" | "operational" | "loan" | "repay" | "equity" | null;

export function PaymentsWorkspace({
  employees,
  customers,
  suppliers,
  invoices,
  sales,
  payments,
  jobs = [],
  expenses = [],
  categorySuggestions = [],
  loans = [],
}: {
  employees: { id: string; name: string; systemRole?: string | null }[];
  customers: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  invoices: InvoiceOption[];
  sales: SaleOption[];
  payments: PaymentRow[];
  jobs?: { id: string; number: string }[];
  expenses?: ExpenseRow[];
  categorySuggestions?: string[];
  loans?: LoanOption[];
}) {
  const [direction, setDirection] = useState<Direction>("incoming");
  const [addModal, setAddModal] = useState<AddModal>(null);

  const classified = useMemo(() => {
    return payments.map((p) => {
      const shape = {
        kind: p.kind,
        notes: p.notes,
        reference: p.reference,
        employeeId: p.employeeId,
        supplierId: p.supplierId,
        customerId: p.customerId,
        invoiceId: p.invoiceId,
        saleId: p.saleId,
        employee: p.employeeSystemRole ? { systemRole: p.employeeSystemRole } : null,
        customer: p.customerName ? { name: p.customerName } : null,
        sale: p.saleNumber ? { number: p.saleNumber } : null,
        invoice: p.invoiceNumber ? { number: p.invoiceNumber } : null,
      };
      const incoming = isIncomingPayment(shape);
      const loan = isLoanRegisterPayment(shape);
      const equity = isOwnerCapitalPayment(shape);
      const outgoing = isOutgoingPayment(shape);
      return {
        ...p,
        incoming,
        outgoing,
        loan,
        equity,
        typeLabel: isLoanProceedsPayment(shape)
          ? "Loan proceeds"
          : isLoanRepaymentPayment(shape)
            ? "Loan repayment"
            : equity
              ? "Owner capital"
              : incoming
                ? incomingPaymentType(shape)
                : outgoingPaymentType(shape),
        refLabel: p.invoiceNumber ?? p.saleNumber ?? p.reference ?? p.notes ?? "—",
      };
    });
  }, [payments]);

  const incomingRows = classified.filter((p) => p.incoming);
  const outgoingRows = classified.filter(
    (p) => !p.loan && !p.equity && (p.outgoing || (!p.incoming && !p.outgoing)),
  );
  const loanRows = classified.filter((p) => p.loan);
  const equityRows = classified.filter((p) => p.equity);
  const rows =
    direction === "incoming"
      ? incomingRows
      : direction === "loan"
        ? loanRows
        : direction === "equity"
          ? equityRows
          : outgoingRows;

  return (
    <div className="stack">
      <div className="inventory-top-tabs" role="tablist" aria-label="Payment direction">
        <button
          type="button"
          role="tab"
          aria-selected={direction === "incoming"}
          className={direction === "incoming" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setDirection("incoming")}
        >
          Incoming Payments
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === "outgoing"}
          className={direction === "outgoing" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setDirection("outgoing")}
        >
          Outgoing Payments
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === "loan"}
          className={direction === "loan" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setDirection("loan")}
        >
          Loan proceeds
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === "equity"}
          className={direction === "equity" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setDirection("equity")}
        >
          Owner capital
        </button>
      </div>

      {direction === "incoming" ? (
        <div className="inventory-top-tabs" role="toolbar" aria-label="Add incoming payment">
          <button
            type="button"
            className="settings-subtab"
            onClick={() => setAddModal("incoming")}
          >
            Add Incoming Payment
          </button>
        </div>
      ) : direction === "loan" ? (
        <div className="inventory-top-tabs" role="toolbar" aria-label="Add loan movement">
          <button type="button" className="settings-subtab" onClick={() => setAddModal("loan")}>
            Add loan proceeds
          </button>
          <button type="button" className="settings-subtab" onClick={() => setAddModal("repay")}>
            Record repayment
          </button>
        </div>
      ) : direction === "equity" ? (
        <div className="inventory-top-tabs" role="toolbar" aria-label="Add owner capital">
          <button type="button" className="settings-subtab" onClick={() => setAddModal("equity")}>
            Add owner capital
          </button>
        </div>
      ) : (
        <div className="inventory-top-tabs" role="toolbar" aria-label="Add outgoing payment">
          <button type="button" className="settings-subtab" onClick={() => setAddModal("salary")}>
            Add Salary Payments
          </button>
          <button
            type="button"
            className="settings-subtab"
            onClick={() => setAddModal("operational")}
          >
            Add Operational Payments
          </button>
        </div>
      )}

      {direction === "loan" ? (
        <Panel className="table-wrap list-dense">
          <p className="muted" style={{ margin: "0 0 0.75rem", fontSize: "0.85rem" }}>
            Loan register — remaining principal on loans payable (2200). Opening loan is the
            balance at books start, not new cash.
          </p>
          <table className="data">
            <thead>
              <tr>
                <th>Lender</th>
                <th>Agreement</th>
                <th>Maturity</th>
                <th>Remaining</th>
              </tr>
            </thead>
            <tbody>
              {loans.map((loan) => (
                <tr key={loan.id}>
                  <td>{loan.lender}</td>
                  <td className="muted">{loan.agreementRef || "—"}</td>
                  <td className="muted">{loan.maturityDate ? formatAppDate(loan.maturityDate) : "—"}</td>
                  <td className="money">{formatTTD(loan.remainingCents)}</td>
                </tr>
              ))}
              {loans.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No loans on the register yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Panel>
      ) : null}

      <Panel className="table-wrap list-dense">
        <p className="muted" style={{ margin: "0 0 0.75rem", fontSize: "0.85rem" }}>
          {direction === "incoming"
            ? "POS till and receivable payments, plus invoice receipts for jobs and services."
            : direction === "loan"
              ? "Loan money in and repayments out. Proceeds increase cash and loans payable; principal repayments do the reverse. Interest is expense, not a loan reduction."
              : direction === "equity"
                ? "Owner capital put into the business. Increases cash and owner's equity — not a loan and not sales."
                : "Salary and owner drawings, plus supplier/stock and categorized operational expenses."}
        </p>
        <table className="data">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Payee</th>
              <th>Reference</th>
              <th>Method</th>
              <th>Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td>{formatAppDate(p.paidAt)}</td>
                <td>
                  <span className="badge">{p.typeLabel}</span>
                </td>
                <td>{p.payee}</td>
                <td className="muted">{p.refLabel}</td>
                <td>{p.method}</td>
                <td className="money">{formatTTD(p.amount)}</td>
                <td>
                  <Link className="btn btn-secondary btn-sm" href={`/payments/${p.id}`}>
                    View
                  </Link>
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">
                  {direction === "incoming"
                    ? "No incoming payments in this period."
                    : direction === "loan"
                      ? "No loan proceeds or repayments in this period."
                      : direction === "equity"
                        ? "No owner capital in this period."
                        : "No outgoing payments in this period."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Panel>

      {direction === "outgoing" ? (
        <ExpensesClient
          showAddForm
          title="Operational expenses"
          jobs={jobs}
          suppliers={suppliers}
          expenses={expenses}
          categorySuggestions={categorySuggestions}
        />
      ) : null}

      {addModal ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="payments-add-title"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.45)",
            display: "grid",
            placeItems: "center",
            zIndex: 50,
            padding: "1rem",
          }}
          onClick={() => setAddModal(null)}
        >
          <div
            className="panel add-entity-modal"
            style={{
              padding: "1.25rem",
              width: "min(720px, 100%)",
              maxHeight: "min(90vh, 920px)",
              overflowY: "auto",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="row"
              style={{
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "0.75rem",
              }}
            >
              <h3 id="payments-add-title" style={{ margin: 0 }}>
                {addModal === "incoming"
                  ? "Add incoming payment"
                  : addModal === "salary"
                    ? "Add salary payment"
                    : addModal === "loan"
                      ? "Add loan proceeds"
                      : addModal === "repay"
                        ? "Record loan repayment"
                        : addModal === "equity"
                          ? "Add owner capital"
                          : "Add operational payment"}
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setAddModal(null)}
              >
                Close
              </button>
            </div>

            {addModal === "incoming" ? (
              <PaymentForm
                mode="incoming"
                customers={customers}
                invoices={invoices}
                sales={sales}
              />
            ) : null}
            {addModal === "salary" ? <SalaryPaymentForm employees={employees} /> : null}
            {addModal === "operational" ? (
              <PaymentForm
                mode="outgoing"
                suppliers={suppliers}
                jobs={jobs}
                categorySuggestions={categorySuggestions}
              />
            ) : null}
            {addModal === "loan" ? <LoanProceedsForm loans={loans} /> : null}
            {addModal === "repay" ? <LoanRepaymentForm loans={loans} /> : null}
            {addModal === "equity" ? <OwnerCapitalForm /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
