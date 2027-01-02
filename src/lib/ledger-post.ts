import { prisma } from "@/lib/prisma";
import {
  companyBooksBounds,
  expenseJournalLines,
  isPreOpenBooksActivity,
  postJournal,
  voidJournal,
  type LedgerLine,
} from "@/lib/ledger";
import { isOwnerEmployee } from "@/lib/owner-drawings";

async function skipBeforeBooksStart(opts: {
  companyId: string;
  date: Date;
  createdAt?: Date | null;
  sourceType: string;
  sourceId: string;
  actorUserId?: string | null;
}) {
  const books = await companyBooksBounds(opts.companyId);
  if (!isPreOpenBooksActivity(opts.date, opts.createdAt, books)) return false;
  await voidJournal({
    companyId: opts.companyId,
    sourceType: opts.sourceType,
    sourceId: opts.sourceId,
    actorUserId: opts.actorUserId,
  });
  return true;
}

export async function postExpenseToLedger(
  expenseId: string,
  actorUserId?: string | null,
) {
  const expense = await prisma.expense.findFirst({ where: { id: expenseId } });
  if (!expense) return;
  if (
    await skipBeforeBooksStart({
      companyId: expense.companyId,
      date: expense.date,
      createdAt: expense.createdAt,
      sourceType: "expense",
      sourceId: expense.id,
      actorUserId,
    })
  ) {
    return;
  }
  const lines = expenseJournalLines({
    category: expense.category,
    amount: expense.amount,
    paid: expense.paid,
  });
  if (!lines.length) {
    await voidJournal({
      companyId: expense.companyId,
      sourceType: "expense",
      sourceId: expense.id,
      actorUserId,
      date: expense.date,
    });
    return;
  }
  await postJournal({
    companyId: expense.companyId,
    date: expense.date,
    memo: expense.description || expense.category,
    sourceType: "expense",
    sourceId: expense.id,
    actorUserId,
    lines,
  });
}

export async function postLoanProceedsToLedger(
  paymentId: string,
  actorUserId?: string | null,
) {
  const pay = await prisma.payment.findFirst({ where: { id: paymentId } });
  if (!pay) return;
  if (
    await skipBeforeBooksStart({
      companyId: pay.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "loan_proceeds",
      sourceId: pay.id,
      actorUserId,
    })
  ) {
    return;
  }
  const cash = Math.max(0, pay.amount);
  const interest = Math.max(0, pay.interestCents ?? 0);
  const principal = Math.max(0, pay.principalCents ?? cash + interest);
  if (principal <= 0 && cash <= 0) return;
  const lines: LedgerLine[] = [];
  if (cash > 0) lines.push({ systemKey: "cash", debit: cash });
  if (interest > 0) lines.push({ systemKey: "interest", debit: interest });
  if (principal > 0) lines.push({ systemKey: "loan", credit: principal });
  await postJournal({
    companyId: pay.companyId,
    date: pay.paidAt,
    memo: pay.notes || pay.reference || "Loan proceeds",
    sourceType: "loan_proceeds",
    sourceId: pay.id,
    actorUserId,
    lines,
  });
}

export async function postLoanRepaymentToLedger(
  paymentId: string,
  actorUserId?: string | null,
) {
  const pay = await prisma.payment.findFirst({ where: { id: paymentId } });
  if (!pay || pay.amount <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: pay.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "loan_repay",
      sourceId: pay.id,
      actorUserId,
    })
  ) {
    return;
  }
  const cash = pay.amount;
  const interest = Math.max(0, Math.min(cash, pay.interestCents ?? 0));
  const principal = Math.max(0, pay.principalCents ?? cash - interest);
  const lines: LedgerLine[] = [{ systemKey: "cash", credit: cash }];
  if (principal > 0) lines.push({ systemKey: "loan", debit: principal });
  if (interest > 0) lines.push({ systemKey: "interest", debit: interest });
  await postJournal({
    companyId: pay.companyId,
    date: pay.paidAt,
    memo: pay.notes || pay.reference || "Loan repayment",
    sourceType: "loan_repay",
    sourceId: pay.id,
    actorUserId,
    lines,
  });
}

export async function postOwnerCapitalToLedger(
  paymentId: string,
  actorUserId?: string | null,
) {
  const pay = await prisma.payment.findFirst({ where: { id: paymentId } });
  if (!pay || pay.amount <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: pay.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "owner_capital",
      sourceId: pay.id,
      actorUserId,
    })
  ) {
    return;
  }
  await postJournal({
    companyId: pay.companyId,
    date: pay.paidAt,
    memo: pay.notes || pay.reference || "Owner capital",
    sourceType: "owner_capital",
    sourceId: pay.id,
    actorUserId,
    lines: [
      { systemKey: "cash", debit: pay.amount },
      { systemKey: "equity", credit: pay.amount },
    ],
  });
}

export async function postSalaryToLedger(paymentId: string, actorUserId?: string | null) {
  const pay = await prisma.payment.findFirst({
    where: { id: paymentId },
    include: { employee: { select: { systemRole: true } } },
  });
  if (!pay || pay.amount <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: pay.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "salary",
      sourceId: pay.id,
      actorUserId,
    })
  ) {
    return;
  }
  const drawings = isOwnerEmployee(pay.employee);
  await postJournal({
    companyId: pay.companyId,
    date: pay.paidAt,
    memo: pay.notes || "Salary",
    sourceType: "salary",
    sourceId: pay.id,
    actorUserId,
    lines: [
      { systemKey: drawings ? "drawings" : "salaries", debit: pay.amount },
      { systemKey: "cash", credit: pay.amount },
    ],
  });
}

export async function postInvoiceIssueToLedger(invoiceId: string, actorUserId?: string | null) {
  const inv = await prisma.invoice.findFirst({ where: { id: invoiceId } });
  if (!inv || inv.total <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: inv.companyId,
      date: inv.issueDate,
      createdAt: inv.createdAt,
      sourceType: "invoice",
      sourceId: inv.id,
      actorUserId,
    })
  ) {
    return;
  }
  if (inv.status === "VOID" || inv.status === "CANCELLED") {
    await voidJournal({
      companyId: inv.companyId,
      sourceType: "invoice",
      sourceId: inv.id,
      actorUserId,
      date: inv.issueDate,
    });
    return;
  }
  const tax = Math.max(0, inv.taxAmount || 0);
  const net = Math.max(0, inv.total - tax);
  const lines: LedgerLine[] = [{ systemKey: "ar", debit: inv.total }];
  if (net > 0) lines.push({ systemKey: "service", credit: net });
  if (tax > 0) lines.push({ systemKey: "vat", credit: tax });
  if (lines.length < 2) return;
  await postJournal({
    companyId: inv.companyId,
    date: inv.issueDate,
    memo: `Invoice ${inv.number}`,
    sourceType: "invoice",
    sourceId: inv.id,
    actorUserId,
    lines,
  });
}

export async function postReceivableCashToLedger(paymentId: string, actorUserId?: string | null) {
  const pay = await prisma.payment.findFirst({ where: { id: paymentId } });
  if (!pay || pay.amount <= 0) return;
  if (pay.supplierId || pay.employeeId) return;
  if (
    await skipBeforeBooksStart({
      companyId: pay.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "receipt",
      sourceId: pay.id,
      actorUserId,
    })
  ) {
    return;
  }
  await postJournal({
    companyId: pay.companyId,
    date: pay.paidAt,
    memo: pay.notes || "Customer payment",
    sourceType: "receipt",
    sourceId: pay.id,
    actorUserId,
    lines: [
      { systemKey: "cash", debit: pay.amount },
      { systemKey: "ar", credit: pay.amount },
    ],
  });
}

export async function postDeferredSupplierToLedger(
  purchaseId: string,
  actorUserId?: string | null,
) {
  const row = await prisma.supplierPurchase.findFirst({ where: { id: purchaseId } });
  if (!row || row.totalCost <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: row.companyId,
      date: row.purchasedAt,
      createdAt: row.createdAt,
      sourceType: "deferred_payable",
      sourceId: row.id,
      actorUserId,
    })
  ) {
    return;
  }
  await postJournal({
    companyId: row.companyId,
    date: row.purchasedAt,
    memo: row.name,
    sourceType: "deferred_payable",
    sourceId: row.id,
    actorUserId,
    lines: [
      { systemKey: "opex", debit: row.totalCost },
      { systemKey: "ap", credit: row.totalCost },
    ],
  });
}

export async function postPayableSettlementToLedger(
  purchaseId: string,
  paymentId: string,
  actorUserId?: string | null,
) {
  const row = await prisma.supplierPurchase.findFirst({ where: { id: purchaseId } });
  const pay = await prisma.payment.findFirst({ where: { id: paymentId } });
  if (!row || !pay || pay.amount <= 0) return;
  if (
    await skipBeforeBooksStart({
      companyId: row.companyId,
      date: pay.paidAt,
      createdAt: pay.createdAt,
      sourceType: "payable_settlement",
      sourceId: `${row.id}:${pay.id}`,
      actorUserId,
    })
  ) {
    return;
  }
  await postJournal({
    companyId: row.companyId,
    date: pay.paidAt,
    memo: `Settle payable — ${row.name}`,
    sourceType: "payable_settlement",
    sourceId: `${row.id}:${pay.id}`,
    actorUserId,
    lines: [
      { systemKey: "ap", debit: pay.amount },
      { systemKey: "cash", credit: pay.amount },
    ],
  });
}

export function isPosTenderNote(notes: string | null | undefined) {
  const n = String(notes || "");
  return n === "POS sale" || n === "POS split payment";
}

export async function postSaleToLedger(saleId: string, actorUserId?: string | null) {
  const sale = await prisma.sale.findFirst({
    where: { id: saleId },
    include: {
      lines: { include: { product: { include: { variables: true } } } },
    },
  });
  if (!sale || sale.status !== "COMPLETED") return;
  if (
    await skipBeforeBooksStart({
      companyId: sale.companyId,
      date: sale.soldAt,
      createdAt: sale.createdAt,
      sourceType: sale.isRefund ? "sale_refund" : "sale",
      sourceId: sale.id,
      actorUserId,
    })
  ) {
    return;
  }

  const { parseVariableOptions, resolveSaleUnitCost } = await import("@/lib/product-variables");
  let cogs = 0;
  for (const line of sale.lines) {
    if (!line.product || line.product.isService) continue;
    const variables = line.product.variables.map((v) => ({
      name: v.name,
      options: parseVariableOptions(v.options),
    }));
    const unitCost = resolveSaleUnitCost(line.product, variables, line.variantLabel);
    const sign = sale.isRefund || line.lineTotal < 0 ? -1 : 1;
    cogs += Math.round(unitCost * line.quantity) * sign;
  }

  const total = sale.total;
  const tax = sale.taxAmount;
  const net = total - tax;
  const cash = Math.max(0, Math.min(sale.amountPaid, Math.abs(total)));
  const ar = Math.abs(total) - cash;

  const lines: LedgerLine[] = [];
  if (sale.isRefund) {
    const absTotal = Math.abs(total);
    const absNet = Math.abs(net);
    const absTax = Math.abs(tax);
    const absCogs = Math.abs(cogs);
    if (absNet) lines.push({ systemKey: "sales", debit: absNet });
    if (absTax) lines.push({ systemKey: "vat", debit: absTax });
    if (cash) lines.push({ systemKey: "cash", credit: cash });
    if (ar > 0) lines.push({ systemKey: "ar", credit: ar });
    if (absCogs > 0) {
      lines.push({ systemKey: "inventory", debit: absCogs });
      lines.push({ systemKey: "cogs", credit: absCogs });
    }
  } else {
    if (cash) lines.push({ systemKey: "cash", debit: cash });
    if (ar > 0) lines.push({ systemKey: "ar", debit: ar });
    if (net > 0) lines.push({ systemKey: "sales", credit: net });
    if (tax > 0) lines.push({ systemKey: "vat", credit: tax });
    if (cogs > 0) {
      lines.push({ systemKey: "cogs", debit: cogs });
      lines.push({ systemKey: "inventory", credit: cogs });
    }
  }

  const debit = lines.reduce((s, l) => s + (l.debit || 0), 0);
  const credit = lines.reduce((s, l) => s + (l.credit || 0), 0);
  if (debit !== credit) {
    const diff = debit - credit;
    if (diff > 0) lines.push({ systemKey: "sales", credit: diff });
    else lines.push({ systemKey: "sales", debit: -diff });
  }

  await postJournal({
    companyId: sale.companyId,
    date: sale.soldAt,
    memo: `${sale.isRefund ? "Refund" : "Sale"} ${sale.number}`,
    sourceType: sale.isRefund ? "sale_refund" : "sale",
    sourceId: sale.id,
    actorUserId,
    lines,
  });
}
