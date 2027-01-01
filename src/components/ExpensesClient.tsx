"use client";

import { FormEvent, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createExpense, deleteExpense, updateExpense } from "@/app/actions";
import { AddEntityTab } from "@/components/AddEntityTab";
import { CategoryInput } from "@/components/CategoryInput";
import { formatTTD, fromCents } from "@/lib/money";
import { Panel } from "@/components/ui";
import { formatAppDate, appDateInputValue, appTodayIsoDate } from "@/lib/timezone";
import { OUTGOING_PAYMENT_METHODS } from "@/lib/constants";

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

export function ExpensesClient({
  jobs,
  suppliers = [],
  expenses,
  categorySuggestions,
  showAddForm = true,
  title,
}: {
  jobs: { id: string; number: string }[];
  suppliers?: { id: string; name: string }[];
  expenses: ExpenseRow[];
  categorySuggestions: string[];
  /** When false, only the expense list/edit UI is shown (add form lives on Payments). */
  showAddForm?: boolean;
  title?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [createPaid, setCreatePaid] = useState(true);

  function refresh() {
    router.refresh();
  }

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    fd.set("paid", createPaid ? "on" : "off");
    startTransition(async () => {
      try {
        await createExpense(fd);
        (e.target as HTMLFormElement).reset();
        setCreatePaid(true);
        refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save expense");
      }
    });
  }

  function onUpdate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const paidNow = fd.get("paid") === "on";
    fd.set("paid", paidNow ? "on" : "off");
    startTransition(async () => {
      try {
        await updateExpense(fd);
        setEditingId(null);
        refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not update expense");
      }
    });
  }

  function onRemove(expense: ExpenseRow) {
    const label = expense.description || expense.category;
    if (!confirm(`Remove expense “${label}” (${formatTTD(expense.amount)})?`)) return;
    setError(null);
    const fd = new FormData();
    fd.set("id", expense.id);
    startTransition(async () => {
      try {
        await deleteExpense(fd);
        if (editingId === expense.id) setEditingId(null);
        refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not remove expense");
      }
    });
  }

  return (
    <div className="stack">
      {error ? (
        <div className="info-banner" style={{ borderColor: "var(--danger)", color: "var(--danger)" }}>
          {error}
        </div>
      ) : null}

      {showAddForm ? (
        <AddEntityTab label="Add expense">
          <p className="muted" style={{ margin: "0 0 1rem", fontSize: "0.85rem" }}>
            Paid expenses record cash out. Unpaid expenses accrue on the income statement and
            payables without reducing bank. Use category <strong>Loan Principal Payment</strong>{" "}
            (paid) to reduce the loan, <strong>Loan Interest</strong> for interest expense, and{" "}
            <strong>VAT payment</strong> to pay down VAT payable.
          </p>
          <form className="form-grid" onSubmit={onCreate} autoComplete="off">
            <label className="field">
              Category
              <CategoryInput
                name="category"
                defaultValue="Other"
                suggestions={categorySuggestions}
                listId="expense-category-suggestions"
                placeholder="e.g. Rent, Loan Interest, VAT payment"
              />
            </label>
            <label className="field">
              Amount (TT$)
              <input name="amount" type="number" step="0.01" min="0.01" required />
            </label>
            <label className="field">
              Supplier
              <select name="supplierId" defaultValue="">
                <option value="">None</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Job
              <select name="jobId" defaultValue="">
                <option value="">Not job-related</option>
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.number}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Date
              <input name="date" type="date" defaultValue={appTodayIsoDate()} />
            </label>
            <label className="field">
              Status
              <select
                value={createPaid ? "paid" : "unpaid"}
                onChange={(e) => setCreatePaid(e.target.value === "paid")}
              >
                <option value="paid">Paid (cash out)</option>
                <option value="unpaid">Unpaid (accrue)</option>
              </select>
            </label>
            {createPaid ? (
              <label className="field">
                Payment method
                <select name="paymentMethod" defaultValue="CASH">
                  {OUTGOING_PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="field full">
              Description
              <input name="description" />
            </label>
            <label className="field full">
              Sales receipt
              <input name="receipt" type="file" accept="image/*,.pdf,application/pdf" />
              <span className="muted" style={{ fontSize: "0.78rem" }}>
                PNG, JPEG, WebP, or PDF
              </span>
            </label>
            <div className="full">
              <button className="btn btn-primary" type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save expense"}
              </button>
            </div>
          </form>
        </AddEntityTab>
      ) : null}

      {title ? <h2 style={{ margin: "0 0 0.5rem", fontSize: "1.1rem" }}>{title}</h2> : null}

      <Panel className="table-wrap list-dense">
        <table className="data">
          <thead>
            <tr>
              <th>Date</th>
              <th>Category</th>
              <th>Description</th>
              <th>Supplier</th>
              <th>Job</th>
              <th>Status</th>
              <th>Amount</th>
              <th>Receipt</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {expenses.map((e) =>
              editingId === e.id ? (
                <tr key={e.id}>
                  <td colSpan={9}>
                    <form className="form-grid" onSubmit={onUpdate} autoComplete="off">
                      <input type="hidden" name="id" value={e.id} />
                      <label className="field">
                        Category
                        <CategoryInput
                          name="category"
                          defaultValue={e.category}
                          suggestions={categorySuggestions}
                          listId={`expense-edit-${e.id}`}
                        />
                      </label>
                      <label className="field">
                        Amount (TT$)
                        <input
                          name="amount"
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          defaultValue={fromCents(e.amount)}
                        />
                      </label>
                      <label className="field">
                        Supplier
                        <select name="supplierId" defaultValue={e.supplierId ?? ""}>
                          <option value="">None</option>
                          {suppliers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Job
                        <select name="jobId" defaultValue={e.jobId ?? ""}>
                          <option value="">Not job-related</option>
                          {jobs.map((j) => (
                            <option key={j.id} value={j.id}>
                              {j.number}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Date
                        <input name="date" type="date" required defaultValue={appDateInputValue(e.date)} />
                      </label>
                      <label className="field">
                        Status
                        <select name="paid" defaultValue={e.paid ? "on" : "off"}>
                          <option value="on">Paid (cash out)</option>
                          <option value="off">Unpaid (accrue)</option>
                        </select>
                      </label>
                      <label className="field">
                        Payment method
                        <select name="paymentMethod" defaultValue={e.paid ? e.paymentMethod : "CASH"}>
                          {OUTGOING_PAYMENT_METHODS.map((m) => (
                            <option key={m.value} value={m.value}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field full">
                        Description
                        <input name="description" defaultValue={e.description ?? ""} />
                      </label>
                      <label className="field full">
                        Replace receipt
                        <input name="receipt" type="file" accept="image/*,.pdf,application/pdf" />
                      </label>
                      {e.receiptData ? (
                        <label className="field full choice-card">
                          <input type="checkbox" name="removeReceipt" />
                          <span>Remove existing receipt</span>
                        </label>
                      ) : null}
                      <div className="full row" style={{ gap: "0.5rem" }}>
                        <button className="btn btn-primary btn-sm" type="submit" disabled={pending}>
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={e.id}>
                  <td>{formatAppDate(new Date(e.date))}</td>
                  <td>{e.category}</td>
                  <td className="muted">{e.description ?? "—"}</td>
                  <td className="muted">{e.supplierName ?? "—"}</td>
                  <td className="muted">{e.jobNumber ?? "—"}</td>
                  <td>
                    <span className={e.paid ? "badge" : "badge badge-warn"}>{e.paid ? "Paid" : "Unpaid"}</span>
                  </td>
                  <td className="money">{formatTTD(e.amount)}</td>
                  <td>
                    {e.receiptData ? (
                      e.receiptData.startsWith("data:application/pdf") ? (
                        <a className="btn btn-secondary btn-sm" href={e.receiptData} download="receipt.pdf">
                          PDF
                        </a>
                      ) : (
                        <a href={e.receiptData} target="_blank" rel="noopener noreferrer">
                          <img
                            src={e.receiptData}
                            alt="Receipt"
                            style={{ maxHeight: 40, maxWidth: 64, objectFit: "cover", borderRadius: 4 }}
                          />
                        </a>
                      )
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    <div className="row" style={{ gap: "0.35rem", justifyContent: "flex-end", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setEditingId(e.id)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={pending}
                        onClick={() => onRemove(e)}
                      >
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ),
            )}
            {expenses.length === 0 ? (
              <tr>
                <td colSpan={9} className="muted">
                  No expenses yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
