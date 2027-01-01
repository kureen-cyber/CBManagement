"use client";

import { useEffect, useMemo, useState } from "react";
import { recordPayment } from "@/app/actions";
import { CategoryInput } from "@/components/CategoryInput";
import { formatTTD, fromCents } from "@/lib/money";
import { DEFERRED_PAYMENT_CODE, DEFERRED_PAYMENT_LABEL } from "@/lib/receivables";
import { appTodayIsoDate } from "@/lib/timezone";
import { OUTGOING_PAYMENT_METHODS } from "@/lib/constants";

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

type PayeeOption =
  | { type: "customer"; id: string; name: string }
  | { type: "supplier"; id: string; name: string };

export function PaymentForm({
  customers = [],
  suppliers = [],
  invoices = [],
  sales = [],
  jobs = [],
  categorySuggestions = [],
  initialInvoiceId = "",
  initialSaleId = "",
  /** incoming = customer POS/Invoice; outgoing = supplier operational outflows */
  mode = "all",
}: {
  customers?: { id: string; name: string }[];
  suppliers?: { id: string; name: string }[];
  invoices?: InvoiceOption[];
  sales?: SaleOption[];
  jobs?: { id: string; number: string }[];
  categorySuggestions?: string[];
  initialInvoiceId?: string;
  initialSaleId?: string;
  mode?: "incoming" | "outgoing" | "all";
}) {
  const showCustomers = mode !== "outgoing";
  const showSuppliers = mode !== "incoming";
  const isOutgoing = mode === "outgoing";
  const allowDeferred = mode === "incoming" || mode === "outgoing";

  const payees = useMemo<PayeeOption[]>(() => {
    return [
      ...(showCustomers
        ? customers.map((c) => ({ type: "customer" as const, id: c.id, name: c.name }))
        : []),
      ...(showSuppliers
        ? suppliers.map((s) => ({ type: "supplier" as const, id: s.id, name: s.name }))
        : []),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }, [customers, suppliers, showCustomers, showSuppliers]);

  const [payeeKey, setPayeeKey] = useState("");
  const [invoiceId, setInvoiceId] = useState(initialInvoiceId);
  const [saleId, setSaleId] = useState(initialSaleId);
  const [incomingType, setIncomingType] = useState<"POS" | "Invoice">(
    initialSaleId ? "POS" : "Invoice",
  );
  const [method, setMethod] = useState(isOutgoing ? "CASH" : "BANK");
  const isDeferred = method === DEFERRED_PAYMENT_CODE;

  const selectedPayee = useMemo(() => {
    if (!payeeKey) return null;
    const [type, id] = payeeKey.split(":");
    return payees.find((p) => p.type === type && p.id === id) || null;
  }, [payeeKey, payees]);

  const isSupplier = selectedPayee?.type === "supplier" || isOutgoing;

  const selectedInvoice = useMemo(
    () => invoices.find((inv) => inv.id === invoiceId) || null,
    [invoices, invoiceId],
  );

  const selectedSale = useMemo(
    () => sales.find((sale) => sale.id === saleId) || null,
    [sales, saleId],
  );

  const selectedReceivable = !isSupplier
    ? incomingType === "POS"
      ? selectedSale
      : selectedInvoice
    : null;

  useEffect(() => {
    if (initialInvoiceId) {
      const inv = invoices.find((i) => i.id === initialInvoiceId);
      if (inv) {
        setInvoiceId(inv.id);
        setSaleId("");
        setIncomingType("Invoice");
        setPayeeKey(`customer:${inv.customerId}`);
      }
    } else if (initialSaleId) {
      const sale = sales.find((s) => s.id === initialSaleId);
      if (sale) {
        setSaleId(sale.id);
        setInvoiceId("");
        setIncomingType("POS");
        setPayeeKey(`customer:${sale.customerId}`);
      }
    }
  }, [initialInvoiceId, initialSaleId, invoices, sales]);

  function onInvoiceChange(id: string) {
    setInvoiceId(id);
    setSaleId("");
    setIncomingType("Invoice");
    const inv = invoices.find((i) => i.id === id);
    if (inv) setPayeeKey(`customer:${inv.customerId}`);
  }

  function onSaleChange(id: string) {
    setSaleId(id);
    setInvoiceId("");
    setIncomingType("POS");
    const sale = sales.find((s) => s.id === id);
    if (sale) setPayeeKey(`customer:${sale.customerId}`);
  }

  function onPayeeChange(key: string) {
    setPayeeKey(key);
    const [type, id] = key.split(":");
    if (type === "supplier") {
      setInvoiceId("");
      setSaleId("");
      return;
    }
    if (selectedInvoice && selectedInvoice.customerId !== id) setInvoiceId("");
    if (selectedSale && selectedSale.customerId !== id) setSaleId("");
  }

  function onIncomingTypeChange(next: "POS" | "Invoice") {
    setIncomingType(next);
    if (next === "POS") setInvoiceId("");
    else setSaleId("");
  }

  const payeeLabel =
    mode === "incoming" ? "Customer" : mode === "outgoing" ? "Supplier" : "Customer / supplier";

  const today = appTodayIsoDate();

  return (
    <form
      action={recordPayment}
      className="form-grid"
      encType={isOutgoing ? "multipart/form-data" : undefined}
      autoComplete="off"
    >
      <input type="hidden" name="kind" value="OPERATIONAL" />
      <input type="hidden" name="payeeKey" value={payeeKey} />

      <label className="field">
        {payeeLabel}
        <select
          name="payeeDisplay"
          required
          value={payeeKey}
          onChange={(e) => onPayeeChange(e.target.value)}
        >
          <option value="" disabled>
            Select
          </option>
          {showCustomers && customers.length > 0 ? (
            mode === "all" ? (
              <optgroup label="Customers">
                {customers.map((c) => (
                  <option key={`customer:${c.id}`} value={`customer:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ) : (
              customers.map((c) => (
                <option key={`customer:${c.id}`} value={`customer:${c.id}`}>
                  {c.name}
                </option>
              ))
            )
          ) : null}
          {showSuppliers && suppliers.length > 0 ? (
            mode === "all" ? (
              <optgroup label="Suppliers">
                {suppliers.map((s) => (
                  <option key={`supplier:${s.id}`} value={`supplier:${s.id}`}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            ) : (
              suppliers.map((s) => (
                <option key={`supplier:${s.id}`} value={`supplier:${s.id}`}>
                  {s.name}
                </option>
              ))
            )
          ) : null}
        </select>
      </label>

      {isOutgoing ? (
        <label className="field">
          Category
          <CategoryInput
            name="category"
            defaultValue="Materials"
            suggestions={categorySuggestions}
            listId="operational-expense-category-suggestions"
            placeholder="e.g. Materials, Fuel, Bank charges"
          />
        </label>
      ) : null}

      {!isDeferred && !isSupplier && (mode === "incoming" || mode === "all") ? (
        <>
          <label className="field">
            Type
            <select
              value={incomingType}
              onChange={(e) => onIncomingTypeChange(e.target.value as "POS" | "Invoice")}
            >
              <option value="Invoice">Invoice</option>
              <option value="POS">POS</option>
            </select>
          </label>
          {incomingType === "Invoice" ? (
            <label className="field">
              Invoice (service / job)
              <select
                name="invoiceId"
                value={invoiceId}
                required={mode === "incoming"}
                onChange={(e) => onInvoiceChange(e.target.value)}
              >
                <option value="">Select invoice</option>
                {invoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.number} — {inv.customerName} — {formatTTD(inv.amountDue)} due
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="field">
              POS sale
              <select
                name="saleId"
                value={saleId}
                required={mode === "incoming"}
                onChange={(e) => onSaleChange(e.target.value)}
              >
                <option value="">Select POS sale</option>
                {sales.map((sale) => (
                  <option key={sale.id} value={sale.id}>
                    {sale.number} — {sale.customerName} — {formatTTD(sale.amountDue)} due
                  </option>
                ))}
              </select>
            </label>
          )}
          {incomingType === "Invoice" ? <input type="hidden" name="saleId" value="" /> : null}
          {incomingType === "POS" ? <input type="hidden" name="invoiceId" value="" /> : null}
        </>
      ) : (
        <>
          <input type="hidden" name="invoiceId" value="" />
          <input type="hidden" name="saleId" value="" />
        </>
      )}

      <label className="field">
        Amount (TT$)
        <input
          name="amount"
          type="number"
          step="0.01"
          min="0.01"
          required
          key={isDeferred ? `${payeeKey}-deferred` : selectedReceivable?.id ?? payeeKey ?? "unallocated"}
          defaultValue={!isDeferred && selectedReceivable ? fromCents(selectedReceivable.amountDue) : ""}
        />
      </label>

      {isOutgoing ? (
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
      ) : null}

      <label className="field">
        {isOutgoing ? "Payment method" : "Method"}
        <select
          name="method"
          value={method}
          onChange={(e) => {
            const next = e.target.value;
            setMethod(next);
            if (next === DEFERRED_PAYMENT_CODE) {
              setInvoiceId("");
              setSaleId("");
            }
          }}
        >
          {OUTGOING_PAYMENT_METHODS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
          {!isOutgoing ? (
            <>
              <option value="DEBIT">Debit card</option>
              <option value="CREDIT">Credit card</option>
            </>
          ) : null}
          {allowDeferred ? (
            <option value={DEFERRED_PAYMENT_CODE}>{DEFERRED_PAYMENT_LABEL}</option>
          ) : null}
        </select>
        {isDeferred ? (
          <span className="muted" style={{ fontSize: "0.78rem", marginTop: "0.25rem" }}>
            {isOutgoing
              ? "This amount is owed to the supplier and will appear on Payables."
              : "This amount is owed by the customer and will appear on Receivables."}
          </span>
        ) : null}
      </label>

      <label className="field">
        {isOutgoing ? "Purchase date" : "Date"}
        <input name="paidAt" type="date" defaultValue={today} />
      </label>

      {isOutgoing ? (
        <>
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
        </>
      ) : null}

      <div className="full">
        <button className="btn btn-primary" type="submit">
          {isDeferred
            ? isOutgoing
              ? "Record deferred payable"
              : "Record deferred receivable"
            : mode === "outgoing" || isSupplier
              ? "Record outgoing payment"
              : mode === "incoming"
                ? "Record incoming payment"
                : "Save payment"}
        </button>
      </div>
    </form>
  );
}
