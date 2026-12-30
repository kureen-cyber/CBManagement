import { prisma } from "@/lib/prisma";
import { DEFERRED_PAYMENT_LABEL } from "@/lib/receivables";

export type PayableRow = {
  id: string;
  source: "deferred" | "expense";
  supplierId: string | null;
  supplierName: string;
  reference: string;
  description: string;
  amount: number;
  dueDate: Date;
  purchasedAt: Date;
};

/**
 * Outstanding payables: unpaid deferred supplier bills + unpaid accrued expenses.
 * Supply-database purchase logs are reference/forecast and are not AP.
 */
export async function fetchOutstandingPayables(companyId: string): Promise<PayableRow[]> {
  const [purchases, unpaidExpenses] = await Promise.all([
    prisma.supplierPurchase.findMany({
      where: {
        companyId,
        settledPaymentId: null,
        OR: [
          { name: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
          { notes: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
        ],
      },
      include: { supplier: true },
      orderBy: [{ purchasedAt: "desc" }],
    }),
    prisma.expense.findMany({
      where: { companyId, paid: false, paymentId: null },
      include: { supplier: { select: { id: true, name: true } } },
      orderBy: { date: "desc" },
    }),
  ]);

  const deferred: PayableRow[] = purchases.map((p) => ({
    id: p.id,
    source: "deferred",
    supplierId: p.supplierId,
    supplierName: p.supplier.name,
    reference: p.id.slice(-8).toUpperCase(),
    description: p.name,
    amount: p.totalCost,
    dueDate: p.purchasedAt,
    purchasedAt: p.purchasedAt,
  }));

  const accrued: PayableRow[] = unpaidExpenses.map((e) => ({
    id: e.id,
    source: "expense",
    supplierId: e.supplierId,
    supplierName: e.supplier?.name || "Accrued expense",
    reference: e.id.slice(-8).toUpperCase(),
    description: e.description || e.category,
    amount: e.amount,
    dueDate: e.date,
    purchasedAt: e.date,
  }));

  return [...deferred, ...accrued].sort(
    (a, b) => b.purchasedAt.getTime() - a.purchasedAt.getTime(),
  );
}

export function payablesTotal(rows: PayableRow[]): number {
  return rows.reduce((sum, row) => sum + row.amount, 0);
}
