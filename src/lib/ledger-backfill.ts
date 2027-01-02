import { prisma } from "@/lib/prisma";
import { DEFERRED_PAYMENT_LABEL } from "@/lib/receivables";
import { incomeStatementSetupFromCompany } from "@/lib/monthly-income-statement";
import {
  ensureChartOfAccounts,
  postOpeningBalances,
  recordAudit,
  reverseJournalById,
  voidJournal,
} from "@/lib/ledger";
import {
  isPosTenderNote,
  postDeferredSupplierToLedger,
  postExpenseToLedger,
  postInvoiceIssueToLedger,
  postPayableSettlementToLedger,
  postReceivableCashToLedger,
  postSalaryToLedger,
  postLoanProceedsToLedger,
  postLoanRepaymentToLedger,
  postOwnerCapitalToLedger,
  postSaleToLedger,
} from "@/lib/ledger-post";
import {
  PAYMENT_KIND_EQUITY,
  PAYMENT_KIND_LOAN,
  PAYMENT_KIND_LOAN_REPAY,
  PAYMENT_KIND_SALARY,
} from "@/lib/owner-drawings";

const BACKFILL_LOCK = "__ledger_backfill__";
const TAX_LOAN_REPAIR = "ledger_tax_loan_v2";
const RECEIPT_AR_REPAIR = "ledger_receipt_ar_v3";

function openingFromCompany(company: {
  incomeStatementCashOnHandCents: number;
  incomeStatementOpeningInventoryCents: number;
  incomeStatementReserveCents: number;
  incomeStatementArCents: number;
  incomeStatementApCents: number;
  incomeStatementLoanCents: number;
  incomeStatementVatCents: number;
}) {
  return {
    cash: company.incomeStatementCashOnHandCents,
    inventory: company.incomeStatementOpeningInventoryCents,
    reserve: company.incomeStatementReserveCents,
    ar: company.incomeStatementArCents,
    ap: company.incomeStatementApCents,
    loan: company.incomeStatementLoanCents,
    vat: company.incomeStatementVatCents,
  };
}

async function repairTaxLoanJournals(companyId: string, actorUserId?: string | null) {
  const done = await prisma.auditEvent.findFirst({
    where: { companyId, action: TAX_LOAN_REPAIR },
    select: { id: true },
  });
  if (done) return;

  const company = await prisma.company.findFirst({ where: { id: companyId } });
  if (!company) return;
  const setup = incomeStatementSetupFromCompany(company);
  if (setup) {
    await postOpeningBalances({
      companyId,
      ...openingFromCompany(company),
      date: setup.startAt,
      actorUserId,
    });
  }

  const expenses = await prisma.expense.findMany({
    where: { companyId },
    select: { id: true },
    orderBy: { date: "asc" },
  });
  for (const e of expenses) {
    await postExpenseToLedger(e.id, actorUserId);
  }

  const invoices = await prisma.invoice.findMany({
    where: { companyId, status: { notIn: ["VOID", "CANCELLED", "DRAFT"] } },
    select: { id: true },
    orderBy: { issueDate: "asc" },
  });
  for (const inv of invoices) {
    await postInvoiceIssueToLedger(inv.id, actorUserId);
  }

  await recordAudit({
    companyId,
    actorUserId,
    action: TAX_LOAN_REPAIR,
    entityType: "Company",
    entityId: companyId,
    details: "Re-posted expenses and invoices for loan principal, interest, and VAT",
  });
}

async function repairReceiptsToAr(companyId: string, actorUserId?: string | null) {
  const done = await prisma.auditEvent.findFirst({
    where: { companyId, action: RECEIPT_AR_REPAIR },
    select: { id: true },
  });
  if (done) return;

  const payments = await prisma.payment.findMany({
    where: { companyId },
    include: { linkedExpense: { select: { id: true } } },
    orderBy: { paidAt: "asc" },
  });
  for (const p of payments) {
    if (
      p.kind === PAYMENT_KIND_SALARY ||
      p.kind === PAYMENT_KIND_LOAN ||
      p.kind === PAYMENT_KIND_LOAN_REPAY ||
      p.kind === PAYMENT_KIND_EQUITY ||
      p.employeeId ||
      p.supplierId
    )
      continue;
    if (isPosTenderNote(p.notes)) continue;
    if (p.linkedExpense) continue;
    if (p.customerId || p.invoiceId || p.saleId) {
      await postReceivableCashToLedger(p.id, actorUserId);
    }
  }

  await recordAudit({
    companyId,
    actorUserId,
    action: RECEIPT_AR_REPAIR,
    entityType: "Company",
    entityId: companyId,
    details: "Customer receipts credited to accounts receivable",
  });
}

async function collapseDuplicateJournals(companyId: string, actorUserId?: string | null) {
  const active = await prisma.journalEntry.findMany({
    where: { companyId, reversedAt: null },
    include: { lines: true },
    orderBy: { createdAt: "asc" },
  });
  const groups = new Map<string, typeof active>();
  for (const entry of active) {
    const key = `${entry.sourceType}:${entry.sourceId}`;
    const list = groups.get(key) || [];
    list.push(entry);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const extras = list.slice(0, -1);
    for (const entry of extras) {
      await reverseJournalById(entry.id, actorUserId);
    }
  }
}

/** Keep historical records, but do not let activity before books start hit the open P&L. */
async function voidPreStartLedgers(companyId: string, actorUserId?: string | null) {
  const company = await prisma.company.findFirst({ where: { id: companyId } });
  if (!company) return;
  const setup = incomeStatementSetupFromCompany(company);
  if (!setup) return;
  const start = setup.startAt;

  const expenses = await prisma.expense.findMany({
    where: { companyId, date: { lt: start } },
    select: { id: true },
  });
  for (const e of expenses) {
    await voidJournal({ companyId, sourceType: "expense", sourceId: e.id, actorUserId });
  }

  const payments = await prisma.payment.findMany({
    where: { companyId, paidAt: { lt: start } },
    select: { id: true },
  });
  for (const p of payments) {
    for (const sourceType of [
      "salary",
      "loan_proceeds",
      "loan_repay",
      "owner_capital",
      "receipt",
    ] as const) {
      await voidJournal({ companyId, sourceType, sourceId: p.id, actorUserId });
    }
  }

  const invoices = await prisma.invoice.findMany({
    where: { companyId, issueDate: { lt: start } },
    select: { id: true },
  });
  for (const inv of invoices) {
    await voidJournal({ companyId, sourceType: "invoice", sourceId: inv.id, actorUserId });
  }

  const sales = await prisma.sale.findMany({
    where: { companyId, soldAt: { lt: start } },
    select: { id: true, isRefund: true },
  });
  for (const s of sales) {
    await voidJournal({
      companyId,
      sourceType: s.isRefund ? "sale_refund" : "sale",
      sourceId: s.id,
      actorUserId,
    });
  }

  const purchases = await prisma.supplierPurchase.findMany({
    where: { companyId, purchasedAt: { lt: start } },
    select: { id: true, settledPaymentId: true },
  });
  for (const row of purchases) {
    await voidJournal({
      companyId,
      sourceType: "deferred_payable",
      sourceId: row.id,
      actorUserId,
    });
    if (row.settledPaymentId) {
      await voidJournal({
        companyId,
        sourceType: "payable_settlement",
        sourceId: `${row.id}:${row.settledPaymentId}`,
        actorUserId,
      });
    }
  }
}

export async function ensureLedgerBackfilled(companyId: string, actorUserId?: string | null) {
  await ensureChartOfAccounts(companyId);

  const [lock, already] = await Promise.all([
    prisma.accountingPeriod.findUnique({
      where: { companyId_periodKey: { companyId, periodKey: BACKFILL_LOCK } },
    }),
    prisma.auditEvent.findFirst({
      where: { companyId, action: "ledger_backfill" },
      select: { id: true },
    }),
  ]);
  if (lock || already) {
    if (!lock) {
      await prisma.accountingPeriod
        .create({
          data: {
            companyId,
            periodKey: BACKFILL_LOCK,
            closedAt: new Date(),
            closedBy: "system",
          },
        })
        .catch(() => undefined);
    }
    await collapseDuplicateJournals(companyId, actorUserId);
    await repairTaxLoanJournals(companyId, actorUserId);
    await repairReceiptsToAr(companyId, actorUserId);
    await voidPreStartLedgers(companyId, actorUserId);
    return;
  }

  try {
    await prisma.accountingPeriod.create({
      data: {
        companyId,
        periodKey: BACKFILL_LOCK,
        closedAt: new Date(),
        closedBy: "system",
      },
    });
  } catch {
    await collapseDuplicateJournals(companyId, actorUserId);
    await repairTaxLoanJournals(companyId, actorUserId);
    await repairReceiptsToAr(companyId, actorUserId);
    await voidPreStartLedgers(companyId, actorUserId);
    return;
  }

  const company = await prisma.company.findFirst({ where: { id: companyId } });
  if (!company) return;

  const setup = incomeStatementSetupFromCompany(company);
  if (setup) {
    await postOpeningBalances({
      companyId,
      ...openingFromCompany(company),
      date: setup.startAt,
      actorUserId,
    });
  }

  const deferred = await prisma.supplierPurchase.findMany({
    where: {
      companyId,
      OR: [
        { name: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
        { notes: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
      ],
    },
    select: { id: true, settledPaymentId: true },
  });
  const settledPaymentIds = new Set(
    deferred.map((d) => d.settledPaymentId).filter((id): id is string => Boolean(id)),
  );

  for (const row of deferred) {
    await postDeferredSupplierToLedger(row.id, actorUserId);
    if (row.settledPaymentId) {
      await postPayableSettlementToLedger(row.id, row.settledPaymentId, actorUserId);
    }
  }

  const expenses = await prisma.expense.findMany({
    where: { companyId },
    select: { id: true, paymentId: true },
    orderBy: { date: "asc" },
  });
  for (const e of expenses) {
    if (e.paymentId && settledPaymentIds.has(e.paymentId)) continue;
    await postExpenseToLedger(e.id, actorUserId);
  }

  const invoices = await prisma.invoice.findMany({
    where: { companyId, status: { notIn: ["VOID", "CANCELLED", "DRAFT"] } },
    select: { id: true },
    orderBy: { issueDate: "asc" },
  });
  for (const inv of invoices) {
    await postInvoiceIssueToLedger(inv.id, actorUserId);
  }

  const sales = await prisma.sale.findMany({
    where: { companyId, status: "COMPLETED" },
    select: { id: true },
    orderBy: { soldAt: "asc" },
  });
  for (const s of sales) {
    await postSaleToLedger(s.id, actorUserId);
  }

  const payments = await prisma.payment.findMany({
    where: { companyId },
    include: { linkedExpense: { select: { id: true } } },
    orderBy: { paidAt: "asc" },
  });
  for (const p of payments) {
    if (p.kind === PAYMENT_KIND_SALARY || p.employeeId) {
      await postSalaryToLedger(p.id, actorUserId);
      continue;
    }
    if (p.kind === PAYMENT_KIND_LOAN) {
      await postLoanProceedsToLedger(p.id, actorUserId);
      continue;
    }
    if (p.kind === PAYMENT_KIND_LOAN_REPAY) {
      await postLoanRepaymentToLedger(p.id, actorUserId);
      continue;
    }
    if (p.kind === PAYMENT_KIND_EQUITY) {
      await postOwnerCapitalToLedger(p.id, actorUserId);
      continue;
    }
    if (p.supplierId) continue;
    if (isPosTenderNote(p.notes)) continue;
    if (p.linkedExpense) continue;
    if (p.customerId || p.invoiceId || (p.saleId && p.notes === "POS receivable payment")) {
      await postReceivableCashToLedger(p.id, actorUserId);
    }
  }

  await voidPreStartLedgers(companyId, actorUserId);

  await recordAudit({
    companyId,
    actorUserId,
    action: "ledger_backfill",
    entityType: "Company",
    entityId: companyId,
    details: "Historical journals posted from operational records",
  });
  await recordAudit({
    companyId,
    actorUserId,
    action: TAX_LOAN_REPAIR,
    entityType: "Company",
    entityId: companyId,
    details: "Included in initial backfill",
  });
  await recordAudit({
    companyId,
    actorUserId,
    action: RECEIPT_AR_REPAIR,
    entityType: "Company",
    entityId: companyId,
    details: "Included in initial backfill",
  });
}
