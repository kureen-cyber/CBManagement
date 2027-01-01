import { prisma } from "@/lib/prisma";
import { PAYMENT_KIND_LOAN, PAYMENT_KIND_LOAN_REPAY } from "@/lib/owner-drawings";

export function loanPrincipalPortion(payment: {
  amount: number;
  principalCents?: number | null;
  interestCents?: number | null;
  kind?: string | null;
}) {
  if (payment.principalCents != null && payment.principalCents >= 0) {
    return payment.principalCents;
  }
  const interest = Math.max(0, payment.interestCents ?? 0);
  const kind = String(payment.kind || "").toUpperCase();
  if (kind === PAYMENT_KIND_LOAN) {
    return payment.amount + interest;
  }
  return Math.max(0, payment.amount - interest);
}

export function loanInterestPortion(payment: {
  amount: number;
  principalCents?: number | null;
  interestCents?: number | null;
  kind?: string | null;
}) {
  if (payment.interestCents != null && payment.interestCents >= 0) {
    return payment.interestCents;
  }
  const principal = loanPrincipalPortion({ ...payment, interestCents: 0 });
  const kind = String(payment.kind || "").toUpperCase();
  if (kind === PAYMENT_KIND_LOAN) {
    return Math.max(0, principal - payment.amount);
  }
  return Math.max(0, payment.amount - principal);
}

export async function ensureOpeningLoan(companyId: string) {
  const company = await prisma.company.findFirst({
    where: { id: companyId },
    select: {
      incomeStatementLoanCents: true,
      incomeStatementStartAt: true,
    },
  });
  const opening = Math.max(0, company?.incomeStatementLoanCents ?? 0);
  if (opening <= 0) return null;

  const existing = await prisma.loan.findFirst({
    where: { companyId, openingPrincipalCents: { gt: 0 } },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  return prisma.loan.create({
    data: {
      companyId,
      lender: "Opening loan",
      agreementRef: "Books opening balance",
      openedAt: company?.incomeStatementStartAt ?? new Date(),
      openingPrincipalCents: opening,
    },
  });
}

export function remainingPrincipalCents(loan: {
  openingPrincipalCents: number;
  payments: {
    amount: number;
    kind: string | null;
    principalCents?: number | null;
    interestCents?: number | null;
  }[];
}) {
  let remaining = Math.max(0, loan.openingPrincipalCents);
  for (const pay of loan.payments) {
    const kind = String(pay.kind || "").toUpperCase();
    const principal = loanPrincipalPortion(pay);
    if (kind === PAYMENT_KIND_LOAN) remaining += principal;
    if (kind === PAYMENT_KIND_LOAN_REPAY) remaining -= principal;
  }
  return remaining;
}
