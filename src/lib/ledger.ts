import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import {
  appYearMonth,
  endOfAppCalendarMonth,
  startOfAppCalendarMonth,
  startOfAppYear,
  endOfAppYear,
} from "@/lib/timezone";

export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

export type LedgerLine = {
  systemKey: string;
  debit?: number;
  credit?: number;
  memo?: string;
};

const CHART: { code: string; name: string; type: AccountType; systemKey: string }[] = [
  { code: "1000", name: "Cash and bank", type: "ASSET", systemKey: "cash" },
  { code: "1100", name: "Accounts receivable", type: "ASSET", systemKey: "ar" },
  { code: "1200", name: "Inventory", type: "ASSET", systemKey: "inventory" },
  { code: "1300", name: "Equipment and other assets", type: "ASSET", systemKey: "equipment" },
  { code: "1400", name: "Reserve / escrow cash", type: "ASSET", systemKey: "reserve" },
  { code: "2000", name: "Accounts payable", type: "LIABILITY", systemKey: "ap" },
  { code: "2100", name: "VAT payable", type: "LIABILITY", systemKey: "vat" },
  { code: "2200", name: "Loans payable", type: "LIABILITY", systemKey: "loan" },
  { code: "3000", name: "Owner's equity", type: "EQUITY", systemKey: "equity" },
  { code: "3100", name: "Owner's drawings", type: "EQUITY", systemKey: "drawings" },
  { code: "4000", name: "Sales revenue", type: "REVENUE", systemKey: "sales" },
  { code: "4100", name: "Service income", type: "REVENUE", systemKey: "service" },
  { code: "4200", name: "Other income", type: "REVENUE", systemKey: "otherIncome" },
  { code: "5000", name: "Cost of goods sold", type: "EXPENSE", systemKey: "cogs" },
  { code: "6000", name: "Operating expenses", type: "EXPENSE", systemKey: "opex" },
  { code: "6100", name: "Salaries and wages", type: "EXPENSE", systemKey: "salaries" },
  { code: "6200", name: "Rent", type: "EXPENSE", systemKey: "rent" },
  { code: "6300", name: "Utilities", type: "EXPENSE", systemKey: "utilities" },
  { code: "6400", name: "Transport", type: "EXPENSE", systemKey: "transport" },
  { code: "6500", name: "Marketing", type: "EXPENSE", systemKey: "marketing" },
  { code: "6600", name: "Bank charges", type: "EXPENSE", systemKey: "bankCharges" },
  { code: "6700", name: "Interest expense", type: "EXPENSE", systemKey: "interest" },
];

function matchCat(category: string, patterns: RegExp[]) {
  const c = category.trim().toLowerCase();
  return patterns.some((p) => p.test(c));
}

export function expenseAccountKey(category: string): string {
  const cat = category || "";
  if (matchCat(cat, [/loan\s*principal|principal\s*payment/i])) return "loan";
  if (matchCat(cat, [/loan\s*interest|interest\s*(expense|payment)|^interest$/i])) {
    return "interest";
  }
  if (matchCat(cat, [/vat\s*(payment|payable|remittance)|sales\s*tax\s*(payment|remittance)|^vat$|^tax$/i])) {
    return "vat";
  }
  if (matchCat(cat, [/capital\s*purchase|capex|^equipment$/i, /^equipment\s+purchase/i])) {
    return "equipment";
  }
  if (matchCat(cat, [/reserve|escrow/i])) return "reserve";
  if (matchCat(cat, [/owner.?s?\s*withdraw|drawings?/i])) return "drawings";
  if (matchCat(cat, [/^rent\b/i, /lease/i])) return "rent";
  if (matchCat(cat, [/utilit/i, /electric/i, /water/i, /internet/i])) return "utilities";
  if (matchCat(cat, [/salary|salaries|wage|payroll|staff/i])) return "salaries";
  if (matchCat(cat, [/transport|fuel|delivery|shipping/i])) return "transport";
  if (matchCat(cat, [/market|advert|promo/i])) return "marketing";
  if (matchCat(cat, [/bank\s*(charges?|fees?)/i])) return "bankCharges";
  if (matchCat(cat, [/^materials?$/i, /^stock$/i, /^cogs$/i])) return "cogs";
  return "opex";
}

export async function ensureChartOfAccounts(companyId: string) {
  const existing = await prisma.account.findMany({ where: { companyId } });
  const have = new Set(existing.map((a) => a.systemKey));
  for (const row of CHART) {
    if (have.has(row.systemKey)) continue;
    await prisma.account.create({
      data: { companyId, ...row },
    });
  }
}

async function accountsByKey(companyId: string) {
  await ensureChartOfAccounts(companyId);
  const rows = await prisma.account.findMany({ where: { companyId } });
  return Object.fromEntries(rows.map((a) => [a.systemKey, a]));
}

function periodKeyOf(date: Date) {
  const parts = appYearMonth(date);
  if (!parts) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }
  return `${parts.year}-${String(parts.monthIndex + 1).padStart(2, "0")}`;
}

async function assertPeriodOpen(companyId: string, date: Date) {
  const periodKey = periodKeyOf(date);
  const closed = await prisma.accountingPeriod.findFirst({
    where: { companyId, periodKey, closedAt: { not: null } },
  });
  if (closed) {
    throw new Error(`Accounting period ${periodKey} is closed`);
  }
}

export async function recordAudit(input: {
  companyId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  details?: string;
}) {
  await prisma.auditEvent.create({
    data: {
      companyId: input.companyId,
      actorUserId: input.actorUserId || null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      details: input.details || null,
    },
  });
}

type Db = Prisma.TransactionClient | typeof prisma;

async function createBalancedEntry(
  db: Db,
  input: {
    companyId: string;
    date: Date;
    memo: string;
    sourceType: string;
    sourceId: string;
    actorUserId?: string | null;
    lines: LedgerLine[];
    accounts: Record<string, { id: string }>;
  },
) {
  const lines = input.lines
    .map((l) => ({
      accountId: input.accounts[l.systemKey]?.id,
      debit: Math.max(0, Math.round(l.debit || 0)),
      credit: Math.max(0, Math.round(l.credit || 0)),
      memo: l.memo || null,
      key: l.systemKey,
    }))
    .filter((l) => l.accountId && (l.debit > 0 || l.credit > 0));

  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  if (lines.length < 2 || debit !== credit || debit <= 0) {
    throw new Error(`Unbalanced journal (${debit} vs ${credit}) for ${input.sourceType}`);
  }

  return db.journalEntry.create({
    data: {
      companyId: input.companyId,
      date: input.date,
      memo: input.memo,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      actorUserId: input.actorUserId || null,
      lines: {
        create: lines.map((l) => ({
          accountId: l.accountId!,
          debit: l.debit,
          credit: l.credit,
          memo: l.memo,
        })),
      },
    },
  });
}

/** Reverse any active journal for this source, then post a new balanced entry. */
export async function postJournal(input: {
  companyId: string;
  date: Date;
  memo: string;
  sourceType: string;
  sourceId: string;
  actorUserId?: string | null;
  lines: LedgerLine[];
}) {
  await assertPeriodOpen(input.companyId, input.date);
  const accounts = await accountsByKey(input.companyId);

  const active = await prisma.journalEntry.findMany({
    where: {
      companyId: input.companyId,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      reversedAt: null,
    },
    include: { lines: true },
  });

  await prisma.$transaction(async (tx) => {
    for (const entry of active) {
      const reverseLines: LedgerLine[] = entry.lines.map((l) => {
        const acc = Object.values(accounts).find((a) => a.id === l.accountId);
        const key = (acc as { systemKey?: string } | undefined)?.systemKey;
        const account = Object.entries(accounts).find(([, v]) => v.id === l.accountId);
        return {
          systemKey: account?.[0] || key || "opex",
          debit: l.credit,
          credit: l.debit,
          memo: l.memo ? `Reversal: ${l.memo}` : "Reversal",
        };
      });
      await tx.journalEntry.update({
        where: { id: entry.id },
        data: { reversedAt: new Date() },
      });
      await createBalancedEntry(tx, {
        companyId: input.companyId,
        date: entry.date,
        memo: `Reversal of ${entry.memo}`,
        sourceType: `${input.sourceType}_reversal`,
        sourceId: entry.id,
        actorUserId: input.actorUserId,
        lines: reverseLines,
        accounts,
      });
    }

    await createBalancedEntry(tx, {
      companyId: input.companyId,
      date: input.date,
      memo: input.memo,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      actorUserId: input.actorUserId,
      lines: input.lines,
      accounts,
    });
  });

  await recordAudit({
    companyId: input.companyId,
    actorUserId: input.actorUserId,
    action: "journal_post",
    entityType: input.sourceType,
    entityId: input.sourceId,
    details: input.memo,
  });
}

/** Reverse one journal by id (leaves other active journals for the same source). */
export async function reverseJournalById(entryId: string, actorUserId?: string | null) {
  const entry = await prisma.journalEntry.findFirst({
    where: { id: entryId, reversedAt: null },
    include: { lines: true },
  });
  if (!entry) return;
  await assertPeriodOpen(entry.companyId, entry.date);
  const accounts = await accountsByKey(entry.companyId);
  await prisma.$transaction(async (tx) => {
    const reverseLines: LedgerLine[] = entry.lines.map((l) => {
      const account = Object.entries(accounts).find(([, v]) => v.id === l.accountId);
      return {
        systemKey: account?.[0] || "opex",
        debit: l.credit,
        credit: l.debit,
        memo: "Reversal",
      };
    });
    await tx.journalEntry.update({
      where: { id: entry.id },
      data: { reversedAt: new Date() },
    });
    await createBalancedEntry(tx, {
      companyId: entry.companyId,
      date: entry.date,
      memo: `Reversal of ${entry.memo}`,
      sourceType: `${entry.sourceType}_reversal`,
      sourceId: entry.id,
      actorUserId,
      lines: reverseLines,
      accounts,
    });
  });
}

export type CompanyBooksBounds = { startAt: Date; setAt: Date };

export async function companyBooksBounds(
  companyId: string,
): Promise<CompanyBooksBounds | null> {
  const company = await prisma.company.findFirst({
    where: { id: companyId },
    select: { incomeStatementSetAt: true, incomeStatementStartAt: true },
  });
  if (!company?.incomeStatementSetAt || !company.incomeStatementStartAt) return null;
  return { startAt: company.incomeStatementStartAt, setAt: company.incomeStatementSetAt };
}

export async function companyBooksStartAt(companyId: string): Promise<Date | null> {
  return (await companyBooksBounds(companyId))?.startAt ?? null;
}

export function isBeforeBooksStart(date: Date, startAt: Date | null | undefined) {
  return Boolean(startAt && date.getTime() < startAt.getTime());
}

/** Document dated before the books month, or entered at/before the owner set the statement. */
export function isPreOpenBooksActivity(
  date: Date,
  createdAt: Date | null | undefined,
  books: CompanyBooksBounds | null | undefined,
) {
  if (!books) return false;
  if (date.getTime() < books.startAt.getTime()) return true;
  if (createdAt && createdAt.getTime() <= books.setAt.getTime()) return true;
  return false;
}

const PAYMENT_JOURNAL_TYPES = [
  "salary",
  "loan_proceeds",
  "loan_repay",
  "owner_capital",
  "receipt",
] as const;

type JournalSourceRef = { sourceType: string; sourceId: string };

type SourceActivity = { date: Date; createdAt: Date };

function sourceKey(sourceType: string, sourceId: string) {
  return `${sourceType}:${sourceId}`;
}

async function loadSourceActivity(
  companyId: string,
  refs: JournalSourceRef[],
): Promise<Map<string, SourceActivity>> {
  const map = new Map<string, SourceActivity>();
  const expenseIds = [...new Set(refs.filter((r) => r.sourceType === "expense").map((r) => r.sourceId))];
  const paymentIds = [
    ...new Set(
      refs
        .filter((r) => (PAYMENT_JOURNAL_TYPES as readonly string[]).includes(r.sourceType))
        .map((r) => r.sourceId),
    ),
  ];
  for (const r of refs.filter((row) => row.sourceType === "payable_settlement")) {
    const payId = r.sourceId.split(":")[1];
    if (payId) paymentIds.push(payId);
  }
  const invoiceIds = [...new Set(refs.filter((r) => r.sourceType === "invoice").map((r) => r.sourceId))];
  const saleIds = [
    ...new Set(
      refs.filter((r) => r.sourceType === "sale" || r.sourceType === "sale_refund").map((r) => r.sourceId),
    ),
  ];
  const payableIds = [
    ...new Set(refs.filter((r) => r.sourceType === "deferred_payable").map((r) => r.sourceId)),
  ];

  const [expenses, payments, invoices, sales, purchases] = await Promise.all([
    expenseIds.length
      ? prisma.expense.findMany({
          where: { id: { in: expenseIds }, companyId },
          select: { id: true, date: true, createdAt: true },
        })
      : [],
    paymentIds.length
      ? prisma.payment.findMany({
          where: { id: { in: [...new Set(paymentIds)] }, companyId },
          select: { id: true, paidAt: true, createdAt: true },
        })
      : [],
    invoiceIds.length
      ? prisma.invoice.findMany({
          where: { id: { in: invoiceIds }, companyId },
          select: { id: true, issueDate: true, createdAt: true },
        })
      : [],
    saleIds.length
      ? prisma.sale.findMany({
          where: { id: { in: saleIds }, companyId },
          select: { id: true, soldAt: true, createdAt: true },
        })
      : [],
    payableIds.length
      ? prisma.supplierPurchase.findMany({
          where: { id: { in: payableIds }, companyId },
          select: { id: true, purchasedAt: true, createdAt: true },
        })
      : [],
  ]);

  for (const e of expenses) map.set(sourceKey("expense", e.id), { date: e.date, createdAt: e.createdAt });
  for (const p of payments) {
    const activity = { date: p.paidAt, createdAt: p.createdAt };
    for (const t of PAYMENT_JOURNAL_TYPES) map.set(sourceKey(t, p.id), activity);
  }
  for (const inv of invoices) {
    map.set(sourceKey("invoice", inv.id), { date: inv.issueDate, createdAt: inv.createdAt });
  }
  for (const s of sales) {
    const activity = { date: s.soldAt, createdAt: s.createdAt };
    map.set(sourceKey("sale", s.id), activity);
    map.set(sourceKey("sale_refund", s.id), activity);
  }
  for (const row of purchases) {
    map.set(sourceKey("deferred_payable", row.id), {
      date: row.purchasedAt,
      createdAt: row.createdAt,
    });
  }
  for (const r of refs.filter((row) => row.sourceType === "payable_settlement")) {
    const payId = r.sourceId.split(":")[1];
    if (!payId) continue;
    const pay = payments.find((p) => p.id === payId);
    if (pay) {
      map.set(sourceKey(r.sourceType, r.sourceId), { date: pay.paidAt, createdAt: pay.createdAt });
    }
  }
  return map;
}

async function resolvePnlActivity(
  companyId: string,
  entries: { sourceType: string; sourceId: string }[],
): Promise<Map<string, SourceActivity | null>> {
  const resolved = new Map<string, SourceActivity | null>();
  const operational: JournalSourceRef[] = [];
  const reversalIds: string[] = [];

  for (const entry of entries) {
    const key = sourceKey(entry.sourceType, entry.sourceId);
    if (entry.sourceType === "opening") {
      resolved.set(key, null);
      continue;
    }
    if (entry.sourceType.endsWith("_reversal")) {
      reversalIds.push(entry.sourceId);
      continue;
    }
    operational.push(entry);
  }

  const originals =
    reversalIds.length > 0
      ? await prisma.journalEntry.findMany({
          where: { id: { in: reversalIds }, companyId },
          select: { id: true, sourceType: true, sourceId: true },
        })
      : [];
  const originalById = new Map(originals.map((o) => [o.id, o]));
  for (const entry of entries) {
    if (!entry.sourceType.endsWith("_reversal")) continue;
    const original = originalById.get(entry.sourceId);
    if (original) operational.push(original);
  }

  const activity = await loadSourceActivity(companyId, operational);

  for (const entry of entries) {
    const key = sourceKey(entry.sourceType, entry.sourceId);
    if (resolved.has(key)) continue;
    if (entry.sourceType.endsWith("_reversal")) {
      const original = originalById.get(entry.sourceId);
      resolved.set(
        key,
        original ? activity.get(sourceKey(original.sourceType, original.sourceId)) ?? null : null,
      );
      continue;
    }
    resolved.set(key, activity.get(key) ?? null);
  }
  return resolved;
}

function activityBelongsOnMonth(
  activity: SourceActivity | null | undefined,
  books: CompanyBooksBounds | null,
  year: number,
  monthIndex: number,
) {
  if (!books || !activity) return false;
  if (isPreOpenBooksActivity(activity.date, activity.createdAt, books)) return false;
  const parts = appYearMonth(activity.date);
  return Boolean(parts && parts.year === year && parts.monthIndex === monthIndex);
}

export async function voidJournal(input: {
  companyId: string;
  sourceType: string;
  sourceId: string;
  actorUserId?: string | null;
  date?: Date;
}) {
  const accounts = await accountsByKey(input.companyId);
  const active = await prisma.journalEntry.findMany({
    where: {
      companyId: input.companyId,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      reversedAt: null,
    },
    include: { lines: true },
  });
  if (!active.length) return;

  for (const entry of active) {
    await assertPeriodOpen(input.companyId, entry.date);
  }

  await prisma.$transaction(async (tx) => {
    for (const entry of active) {
      const reverseLines: LedgerLine[] = entry.lines.map((l) => {
        const account = Object.entries(accounts).find(([, v]) => v.id === l.accountId);
        return {
          systemKey: account?.[0] || "opex",
          debit: l.credit,
          credit: l.debit,
          memo: "Reversal",
        };
      });
      await tx.journalEntry.update({
        where: { id: entry.id },
        data: { reversedAt: new Date() },
      });
      await createBalancedEntry(tx, {
        companyId: input.companyId,
        date: entry.date,
        memo: `Reversal of ${entry.memo}`,
        sourceType: `${input.sourceType}_reversal`,
        sourceId: entry.id,
        actorUserId: input.actorUserId,
        lines: reverseLines,
        accounts,
      });
    }
  });
}

export function expenseJournalLines(opts: {
  category: string;
  amount: number;
  paid: boolean;
}): LedgerLine[] {
  const amount = opts.amount;
  if (amount <= 0) return [];
  const expenseKey = expenseAccountKey(opts.category);
  if (expenseKey === "loan") {
    return opts.paid
      ? [
          { systemKey: "loan", debit: amount },
          { systemKey: "cash", credit: amount },
        ]
      : [
          { systemKey: "equity", debit: amount },
          { systemKey: "loan", credit: amount },
        ];
  }
  if (expenseKey === "vat") {
    return opts.paid
      ? [
          { systemKey: "vat", debit: amount },
          { systemKey: "cash", credit: amount },
        ]
      : [
          { systemKey: "vat", debit: amount },
          { systemKey: "ap", credit: amount },
        ];
  }
  if (expenseKey === "equipment") {
    return opts.paid
      ? [
          { systemKey: "equipment", debit: amount },
          { systemKey: "cash", credit: amount },
        ]
      : [
          { systemKey: "equipment", debit: amount },
          { systemKey: "ap", credit: amount },
        ];
  }
  if (expenseKey === "drawings") {
    return opts.paid
      ? [
          { systemKey: "drawings", debit: amount },
          { systemKey: "cash", credit: amount },
        ]
      : [
          { systemKey: "drawings", debit: amount },
          { systemKey: "ap", credit: amount },
        ];
  }
  if (expenseKey === "reserve") {
    return opts.paid
      ? [
          { systemKey: "reserve", debit: amount },
          { systemKey: "cash", credit: amount },
        ]
      : [
          { systemKey: "reserve", debit: amount },
          { systemKey: "ap", credit: amount },
        ];
  }
  return opts.paid
    ? [
        { systemKey: expenseKey, debit: amount },
        { systemKey: "cash", credit: amount },
      ]
    : [
        { systemKey: expenseKey, debit: amount },
        { systemKey: "ap", credit: amount },
      ];
}

type AccountRow = { id: string; code: string; name: string; type: string; systemKey: string };

export type TrialBalanceRow = {
  code: string;
  name: string;
  type: string;
  debit: number;
  credit: number;
};

export async function fetchTrialBalance(
  companyId: string,
  asOf: Date = new Date(),
): Promise<{ rows: TrialBalanceRow[]; totalDebit: number; totalCredit: number; balanced: boolean }> {
  await ensureChartOfAccounts(companyId);
  const [accounts, lines] = await Promise.all([
    prisma.account.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    prisma.journalLine.findMany({
      where: {
        entry: { companyId, reversedAt: null, date: { lte: asOf } },
      },
      select: { accountId: true, debit: true, credit: true },
    }),
  ]);

  const sums = new Map<string, { debit: number; credit: number }>();
  for (const l of lines) {
    const cur = sums.get(l.accountId) || { debit: 0, credit: 0 };
    cur.debit += l.debit;
    cur.credit += l.credit;
    sums.set(l.accountId, cur);
  }

  const rows: TrialBalanceRow[] = accounts.map((a: AccountRow) => {
    const s = sums.get(a.id) || { debit: 0, credit: 0 };
    const net = s.debit - s.credit;
    return {
      code: a.code,
      name: a.name,
      type: a.type,
      debit: Math.max(0, net),
      credit: Math.max(0, -net),
    };
  });

  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export async function fetchGlBalanceSheet(companyId: string, businessName: string, asOf = new Date()) {
  const tb = await fetchTrialBalance(companyId, asOf);
  const byType = (type: string) =>
    tb.rows.filter((r) => r.type === type && (r.debit > 0 || r.credit > 0));

  const assetRows = byType("ASSET");
  const liabRows = byType("LIABILITY");
  const equityRows = byType("EQUITY");
  const revenue = tb.rows.filter((r) => r.type === "REVENUE").reduce((s, r) => s + r.credit - r.debit, 0);
  const expense = tb.rows.filter((r) => r.type === "EXPENSE").reduce((s, r) => s + r.debit - r.credit, 0);
  const netIncome = revenue - expense;

  const assets = assetRows.reduce((s, r) => s + r.debit - r.credit, 0);
  const liabilities = liabRows.reduce((s, r) => s + r.credit - r.debit, 0);
  const equityBase = equityRows.reduce((s, r) => s + r.credit - r.debit, 0);
  const equity = equityBase + netIncome;

  const asOfLabel = asOf.toLocaleDateString("en-TT", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  type Line = { id: string; label: string; amount: number; kind: "section" | "line" | "total"; indent?: boolean };
  const line = (id: string, label: string, amount: number, kind: "line" | "total" = "line", indent = true): Line => ({
    id,
    label,
    amount,
    kind,
    indent,
  });
  const section = (id: string, label: string): Line => ({ id, label, amount: 0, kind: "section" });

  return {
    businessName,
    asOfLabel,
    assets: [
      section("assets", "Assets"),
      ...assetRows.map((r) => line(r.code, `${r.code} ${r.name}`, r.debit - r.credit)),
      line("total-assets", "Total assets", assets, "total", false),
    ],
    liabilities: [
      section("liabilities", "Liabilities"),
      ...liabRows.map((r) => line(r.code, `${r.code} ${r.name}`, r.credit - r.debit)),
      line("total-liabilities", "Total liabilities", liabilities, "total", false),
    ],
    equity: [
      section("equity", "Equity"),
      ...equityRows.map((r) => line(r.code, `${r.code} ${r.name}`, r.credit - r.debit)),
      line("ni", "Current period net income", netIncome),
      line("total-equity", "Total equity", equity, "total", false),
    ],
    totalAssets: assets,
    totalLiabilities: liabilities,
    totalEquity: equity,
    balanced: assets === liabilities + equity,
  };
}

export type GlPnlRow = { id: string; label: string; amount: number; kind: "section" | "line" | "total" };

export type GlYearlyPnlRow = {
  id: string;
  label: string;
  kind: "section" | "line" | "total";
  months: number[] | null;
  total: number | null;
};

function pnlSignedAmount(
  type: string,
  debit: number,
  credit: number,
) {
  return type === "REVENUE" || type === "LIABILITY" || type === "EQUITY"
    ? credit - debit
    : debit - credit;
}

function buildGlPnlRows(
  accounts: AccountRow[],
  amountOf: (accountId: string) => number,
): { rows: GlPnlRow[]; totalRevenue: number; net: number } {
  const revenueAcc = accounts.filter((a) => a.type === "REVENUE");
  const cogs = accounts.find((a) => a.systemKey === "cogs");
  const expenseAcc = accounts.filter((a) => a.type === "EXPENSE" && a.systemKey !== "cogs");

  const revenueRows = revenueAcc
    .map((a) => ({ id: a.code, label: a.name, amount: amountOf(a.id), kind: "line" as const }))
    .filter((r) => r.amount !== 0);
  const totalRevenue = revenueRows.reduce((s, r) => s + r.amount, 0);
  const cogsAmt = cogs ? amountOf(cogs.id) : 0;
  const gross = totalRevenue - cogsAmt;
  const opexRows = expenseAcc
    .map((a) => ({ id: a.code, label: a.name, amount: amountOf(a.id), kind: "line" as const }))
    .filter((r) => r.amount !== 0);
  const totalOpex = opexRows.reduce((s, r) => s + r.amount, 0);
  const net = gross - totalOpex;

  return {
    totalRevenue,
    net,
    rows: [
      { id: "rev", label: "Revenue", amount: 0, kind: "section" },
      ...revenueRows,
      { id: "trev", label: "Total revenue", amount: totalRevenue, kind: "total" },
      { id: "cogs-s", label: "Cost of sales", amount: 0, kind: "section" },
      { id: "cogs", label: "Cost of goods sold", amount: cogsAmt, kind: "line" },
      { id: "gp", label: "Gross profit", amount: gross, kind: "total" },
      { id: "opex-s", label: "Operating expenses", amount: 0, kind: "section" },
      ...opexRows,
      { id: "topex", label: "Total operating expenses", amount: totalOpex, kind: "total" },
      { id: "np", label: "Net profit", amount: net, kind: "total" },
    ],
  };
}

export async function fetchGlIncomeStatement(
  companyId: string,
  year: number,
  month: number,
  businessName: string,
) {
  await ensureChartOfAccounts(companyId);
  const start = startOfAppCalendarMonth(year, month - 1);
  const end = endOfAppCalendarMonth(year, month - 1);
  const monthIndex = month - 1;
  const [books, accounts, lines] = await Promise.all([
    companyBooksBounds(companyId),
    prisma.account.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    prisma.journalLine.findMany({
      where: {
        entry: { companyId, reversedAt: null, date: { gte: start, lte: end } },
      },
      select: {
        accountId: true,
        debit: true,
        credit: true,
        entry: { select: { sourceType: true, sourceId: true } },
      },
    }),
  ]);
  const activityBySource = await resolvePnlActivity(
    companyId,
    lines.map((l) => l.entry),
  );
  const sums = new Map<string, number>();
  for (const a of accounts) sums.set(a.id, 0);
  for (const l of lines) {
    const acc = accounts.find((a) => a.id === l.accountId);
    if (!acc) continue;
    const activity = activityBySource.get(sourceKey(l.entry.sourceType, l.entry.sourceId));
    if (!activityBelongsOnMonth(activity, books, year, monthIndex)) continue;
    sums.set(acc.id, (sums.get(acc.id) || 0) + pnlSignedAmount(acc.type, l.debit, l.credit));
  }

  const built = buildGlPnlRows(accounts, (id) => sums.get(id) || 0);
  const monthLabel = start.toLocaleDateString("en-TT", { month: "long", year: "numeric" });
  return {
    businessName,
    year,
    month,
    monthLabel,
    rows: built.rows,
    totalRevenue: built.totalRevenue,
    net: built.net,
  };
}

export async function fetchGlIncomeStatementYear(
  companyId: string,
  year: number,
  businessName: string,
) {
  await ensureChartOfAccounts(companyId);
  const start = startOfAppYear(year);
  const end = endOfAppYear(year);
  const [books, accounts, lines] = await Promise.all([
    companyBooksBounds(companyId),
    prisma.account.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    prisma.journalLine.findMany({
      where: {
        entry: { companyId, reversedAt: null, date: { gte: start, lte: end } },
      },
      select: {
        accountId: true,
        debit: true,
        credit: true,
        entry: { select: { sourceType: true, sourceId: true } },
      },
    }),
  ]);
  const activityBySource = await resolvePnlActivity(
    companyId,
    lines.map((l) => l.entry),
  );

  const monthly = Array.from({ length: 12 }, () => {
    const sums = new Map<string, number>();
    for (const a of accounts) sums.set(a.id, 0);
    return sums;
  });

  for (const l of lines) {
    const acc = accounts.find((a) => a.id === l.accountId);
    if (!acc) continue;
    const activity = activityBySource.get(sourceKey(l.entry.sourceType, l.entry.sourceId));
    if (!activity) continue;
    const parts = appYearMonth(activity.date);
    if (!parts || parts.year !== year) continue;
    if (!activityBelongsOnMonth(activity, books, year, parts.monthIndex)) continue;
    const bucket = monthly[parts.monthIndex];
    if (!bucket) continue;
    bucket.set(acc.id, (bucket.get(acc.id) || 0) + pnlSignedAmount(acc.type, l.debit, l.credit));
  }

  const amountAt = (monthIndex: number, accountId: string) =>
    monthly[monthIndex]?.get(accountId) || 0;
  const yearTotal = (accountId: string) =>
    monthly.reduce((s, m) => s + (m.get(accountId) || 0), 0);

  const revenueAcc = accounts.filter((a) => a.type === "REVENUE");
  const cogs = accounts.find((a) => a.systemKey === "cogs");
  const expenseAcc = accounts.filter((a) => a.type === "EXPENSE" && a.systemKey !== "cogs");

  const revenueLines = revenueAcc
    .map((a) => ({
      id: a.code,
      label: a.name,
      kind: "line" as const,
      months: monthly.map((_, i) => amountAt(i, a.id)),
      total: yearTotal(a.id),
    }))
    .filter((r) => r.total !== 0);

  const cogsMonths = monthly.map((_, i) => (cogs ? amountAt(i, cogs.id) : 0));
  const revenueMonths = monthly.map((_, i) =>
    revenueAcc.reduce((s, a) => s + amountAt(i, a.id), 0),
  );
  const opexLines = expenseAcc
    .map((a) => ({
      id: a.code,
      label: a.name,
      kind: "line" as const,
      months: monthly.map((_, i) => amountAt(i, a.id)),
      total: yearTotal(a.id),
    }))
    .filter((r) => r.total !== 0);
  const opexMonths = monthly.map((_, i) =>
    expenseAcc.reduce((s, a) => s + amountAt(i, a.id), 0),
  );
  const grossMonths = revenueMonths.map((rev, i) => rev - (cogsMonths[i] || 0));
  const netMonths = grossMonths.map((g, i) => g - (opexMonths[i] || 0));

  const line = (
    id: string,
    label: string,
    months: number[],
    kind: "line" | "total" = "line",
  ): GlYearlyPnlRow => ({
    id,
    label,
    kind,
    months,
    total: months.reduce((s, v) => s + v, 0),
  });
  const section = (id: string, label: string): GlYearlyPnlRow => ({
    id,
    label,
    kind: "section",
    months: null,
    total: null,
  });

  const rows: GlYearlyPnlRow[] = [
    section("rev", "Revenue"),
    ...revenueLines,
    line("trev", "Total revenue", revenueMonths, "total"),
    section("cogs-s", "Cost of sales"),
    line("cogs", "Cost of goods sold", cogsMonths),
    line("gp", "Gross profit", grossMonths, "total"),
    section("opex-s", "Operating expenses"),
    ...opexLines,
    line("topex", "Total operating expenses", opexMonths, "total"),
    line("np", "Net profit", netMonths, "total"),
  ];

  return { businessName, year, rows };
}

export async function fetchGlCashLedger(companyId: string) {
  await ensureChartOfAccounts(companyId);
  const cash = await prisma.account.findFirst({ where: { companyId, systemKey: "cash" } });
  if (!cash) {
    return { movements: [], balance: 0, totalIn: 0, totalOut: 0 };
  }
  const lines = await prisma.journalLine.findMany({
    where: {
      accountId: cash.id,
      entry: { companyId, reversedAt: null },
    },
    include: { entry: true },
    orderBy: { entry: { date: "asc" } },
  });

  let balance = 0;
  let totalIn = 0;
  let totalOut = 0;
  const chronological = lines.map((l) => {
    if (l.debit > 0) {
      balance += l.debit;
      totalIn += l.debit;
      return {
        id: l.id,
        date: l.entry.date,
        description: l.memo || l.entry.memo,
        reference: l.entry.sourceId.slice(-8).toUpperCase(),
        type: "in" as const,
        amount: l.debit,
        category: l.entry.sourceType,
        runningBalance: balance,
      };
    }
    balance -= l.credit;
    totalOut += l.credit;
    return {
      id: l.id,
      date: l.entry.date,
      description: l.memo || l.entry.memo,
      reference: l.entry.sourceId.slice(-8).toUpperCase(),
      type: "out" as const,
      amount: l.credit,
      category: l.entry.sourceType,
      runningBalance: balance,
    };
  });

  return {
    movements: chronological.reverse(),
    balance,
    totalIn,
    totalOut,
  };
}

export async function postOpeningBalances(opts: {
  companyId: string;
  cash: number;
  inventory: number;
  reserve: number;
  ar?: number;
  ap?: number;
  loan?: number;
  vat?: number;
  date: Date;
  actorUserId?: string | null;
}) {
  const cash = Math.max(0, Math.round(opts.cash || 0));
  const inventory = Math.max(0, Math.round(opts.inventory || 0));
  const reserve = Math.max(0, Math.round(opts.reserve || 0));
  const ar = Math.max(0, Math.round(opts.ar || 0));
  const ap = Math.max(0, Math.round(opts.ap || 0));
  const loan = Math.max(0, Math.round(opts.loan || 0));
  const vat = Math.max(0, Math.round(opts.vat || 0));
  const assets = cash + inventory + reserve + ar;
  const liabilities = ap + loan + vat;
  const equity = assets - liabilities;
  if (assets <= 0 && liabilities <= 0) {
    await voidJournal({
      companyId: opts.companyId,
      sourceType: "opening",
      sourceId: opts.companyId,
      actorUserId: opts.actorUserId,
      date: opts.date,
    });
    return;
  }

  const lines: LedgerLine[] = [];
  if (cash) lines.push({ systemKey: "cash", debit: cash });
  if (inventory) lines.push({ systemKey: "inventory", debit: inventory });
  if (reserve) lines.push({ systemKey: "reserve", debit: reserve });
  if (ar) lines.push({ systemKey: "ar", debit: ar });
  if (ap) lines.push({ systemKey: "ap", credit: ap });
  if (loan) lines.push({ systemKey: "loan", credit: loan });
  if (vat) lines.push({ systemKey: "vat", credit: vat });
  if (equity > 0) lines.push({ systemKey: "equity", credit: equity });
  if (equity < 0) lines.push({ systemKey: "equity", debit: -equity });

  await postJournal({
    companyId: opts.companyId,
    date: opts.date,
    memo: "Opening balances",
    sourceType: "opening",
    sourceId: opts.companyId,
    actorUserId: opts.actorUserId,
    lines,
  });
}

export async function closeAccountingPeriod(opts: {
  companyId: string;
  periodKey: string;
  closedBy: string;
}) {
  const periodKey = opts.periodKey.trim();
  if (!/^\d{4}-\d{2}$/.test(periodKey)) {
    throw new Error("Period must be YYYY-MM");
  }
  const existing = await prisma.accountingPeriod.findUnique({
    where: { companyId_periodKey: { companyId: opts.companyId, periodKey } },
  });
  if (existing?.closedAt) {
    throw new Error(`Accounting period ${periodKey} is already closed`);
  }
  await prisma.accountingPeriod.upsert({
    where: { companyId_periodKey: { companyId: opts.companyId, periodKey } },
    create: {
      companyId: opts.companyId,
      periodKey,
      closedAt: new Date(),
      closedBy: opts.closedBy,
    },
    update: { closedAt: new Date(), closedBy: opts.closedBy },
  });
  await recordAudit({
    companyId: opts.companyId,
    actorUserId: opts.closedBy,
    action: "period_close",
    entityType: "AccountingPeriod",
    entityId: periodKey,
  });
}

export async function reopenAccountingPeriod(opts: {
  companyId: string;
  periodKey: string;
  reopenedBy: string;
}) {
  const periodKey = opts.periodKey.trim();
  if (!/^\d{4}-\d{2}$/.test(periodKey)) {
    throw new Error("Period must be YYYY-MM");
  }
  const existing = await prisma.accountingPeriod.findUnique({
    where: { companyId_periodKey: { companyId: opts.companyId, periodKey } },
  });
  if (!existing?.closedAt) {
    throw new Error(`Accounting period ${periodKey} is not closed`);
  }
  await prisma.accountingPeriod.update({
    where: { id: existing.id },
    data: { closedAt: null, closedBy: null },
  });
  await recordAudit({
    companyId: opts.companyId,
    actorUserId: opts.reopenedBy,
    action: "period_reopen",
    entityType: "AccountingPeriod",
    entityId: periodKey,
  });
}

export async function fetchClosedPeriods(companyId: string) {
  const rows = await prisma.accountingPeriod.findMany({
    where: {
      companyId,
      closedAt: { not: null },
      periodKey: { not: "__ledger_backfill__" },
    },
    orderBy: { periodKey: "desc" },
  });
  return rows.map((r) => ({
    periodKey: r.periodKey,
    closedAt: r.closedAt!,
    closedBy: r.closedBy,
  }));
}

export async function fetchJournalRegister(companyId: string) {
  const entries = await prisma.journalEntry.findMany({
    where: {
      companyId,
      reversedAt: null,
      NOT: { sourceType: { contains: "_reversal" } },
    },
    include: {
      lines: { include: { account: true } },
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 500,
  });
  return entries.map((e) => {
    const debit = e.lines.reduce((s, l) => s + l.debit, 0);
    const credit = e.lines.reduce((s, l) => s + l.credit, 0);
    return {
      id: e.id,
      date: e.date,
      memo: e.memo,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversed: Boolean(e.reversedAt),
      debit,
      credit,
      lines: e.lines.map((l) => ({
        id: l.id,
        code: l.account.code,
        name: l.account.name,
        debit: l.debit,
        credit: l.credit,
        memo: l.memo,
      })),
    };
  });
}
