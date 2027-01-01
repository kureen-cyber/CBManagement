import {
  isSalaryPayment,
  PAYMENT_KIND_EQUITY,
  PAYMENT_KIND_LOAN,
  PAYMENT_KIND_LOAN_REPAY,
} from "@/lib/owner-drawings";

export type PaymentDirection = "incoming" | "outgoing" | "loan" | "equity";
export type IncomingPaymentType = "POS" | "Invoice";
export type OutgoingPaymentType = "Salary" | "Operational";

export function isLoanProceedsPayment(payment: ClassifiablePayment): boolean {
  return String(payment.kind || "").toUpperCase() === PAYMENT_KIND_LOAN;
}

export function isLoanRepaymentPayment(payment: ClassifiablePayment): boolean {
  return String(payment.kind || "").toUpperCase() === PAYMENT_KIND_LOAN_REPAY;
}

export function isLoanRegisterPayment(payment: ClassifiablePayment): boolean {
  return isLoanProceedsPayment(payment) || isLoanRepaymentPayment(payment);
}

export function isOwnerCapitalPayment(payment: ClassifiablePayment): boolean {
  return String(payment.kind || "").toUpperCase() === PAYMENT_KIND_EQUITY;
}

type ClassifiablePayment = {
  kind?: string | null;
  notes?: string | null;
  reference?: string | null;
  employeeId?: string | null;
  supplierId?: string | null;
  customerId?: string | null;
  invoiceId?: string | null;
  saleId?: string | null;
  employee?: { systemRole?: string | null } | null;
  customer?: { name?: string | null } | null;
  sale?: { number?: string | null } | null;
  invoice?: { number?: string | null } | null;
};

function looksLikePos(payment: ClassifiablePayment): boolean {
  if (payment.saleId || payment.sale) return true;
  const ref = String(payment.reference || "").trim();
  if (/^POS/i.test(ref)) return true;
  const blob = `${ref} ${payment.notes || ""}`.toLowerCase();
  return blob.includes("pos");
}

/** Outgoing = salary/owner drawings or supplier / operational outflows. */
export function isOutgoingPayment(payment: ClassifiablePayment): boolean {
  if (isLoanRegisterPayment(payment) || isOwnerCapitalPayment(payment)) return false;
  if (isSalaryPayment(payment)) return true;
  if (payment.supplierId) return true;
  return false;
}

/** Incoming = POS till/receivable payments and invoice (job/service) receipts. */
export function isIncomingPayment(payment: ClassifiablePayment): boolean {
  if (isLoanRegisterPayment(payment) || isOwnerCapitalPayment(payment)) return false;
  if (isOutgoingPayment(payment)) return false;
  if (payment.invoiceId || payment.saleId) return true;
  if (looksLikePos(payment)) return true;
  return Boolean(payment.customerId);
}

export function paymentDirection(payment: ClassifiablePayment): PaymentDirection {
  if (isLoanRegisterPayment(payment)) return "loan";
  if (isOwnerCapitalPayment(payment)) return "equity";
  return isOutgoingPayment(payment) ? "outgoing" : "incoming";
}

export function incomingPaymentType(payment: ClassifiablePayment): IncomingPaymentType {
  if (looksLikePos(payment)) return "POS";
  return "Invoice";
}

export function outgoingPaymentType(payment: ClassifiablePayment): OutgoingPaymentType {
  return isSalaryPayment(payment) ? "Salary" : "Operational";
}
