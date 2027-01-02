"use server";

import { revalidatePath } from "next/cache";
import { requireCompany } from "@/lib/company";
import {
  closeAccountingPeriod,
  postOpeningBalances,
  reopenAccountingPeriod,
} from "@/lib/ledger";
import { voidPreStartLedgers } from "@/lib/ledger-backfill";
import { sendEmail } from "@/lib/email";
import { isValidEmail } from "@/lib/document-email";
import { formatTTD, toCents } from "@/lib/money";
import {
  extractSingleMonth,
  fetchMonthlyIncomeStatement,
  INCOME_STATEMENT_MONTHS,
  incomeStatementSetupFromCompany,
  snapshotOpeningInventoryCents,
} from "@/lib/monthly-income-statement";
import { receiptHeaderText } from "@/lib/settings";
import { formatAppMonthYear, startOfAppMonth } from "@/lib/timezone";
import { prisma } from "@/lib/prisma";
import type { MoneyMixPlan } from "@/lib/money-mix";

function buildIncomeStatementHtml(opts: {
  businessName: string;
  monthLabel: string;
  year: number;
  rows: { label: string; amount: number; kind: string }[];
}) {
  const bodyRows = opts.rows
    .map(
      (r) =>
        `<tr>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb">${r.label}</td>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:right">${formatTTD(r.amount)}</td>
        </tr>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;color:#111;max-width:640px;margin:0 auto;padding:24px">
  <h2 style="margin:0 0 4px">${opts.businessName}</h2>
  <p style="margin:0 0 16px;color:#6b7280">Income Statement — ${opts.monthLabel} ${opts.year}</p>
  <table style="width:100%;border-collapse:collapse">${bodyRows}</table>
</body></html>`;
}

function nonNegCents(value: unknown) {
  const n = toCents(Number(value) || 0);
  if (n < 0) throw new Error("Opening amounts cannot be negative");
  return n;
}

export async function setIncomeStatement(input: {
  cashOnHand: number;
  reserveEscrow: number;
  accountsReceivable?: number;
  accountsPayable?: number;
  loanPrincipal?: number;
  vatPayable?: number;
}) {
  const { companyId, company, user } = await requireCompany();
  if (incomeStatementSetupFromCompany(company)) {
    return { error: "Income statement is already set for this company" };
  }

  let cashOnHandCents: number;
  let reserveCents: number;
  let arCents: number;
  let apCents: number;
  let loanCents: number;
  let vatCents: number;
  try {
    cashOnHandCents = nonNegCents(input.cashOnHand);
    reserveCents = nonNegCents(input.reserveEscrow);
    arCents = nonNegCents(input.accountsReceivable);
    apCents = nonNegCents(input.accountsPayable);
    loanCents = nonNegCents(input.loanPrincipal);
    vatCents = nonNegCents(input.vatPayable);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid opening amounts" };
  }

  const setAt = new Date();
  const startAt = startOfAppMonth(setAt);
  const openingInventoryCents = await snapshotOpeningInventoryCents(
    companyId,
    startAt,
    setAt,
  );

  await prisma.company.update({
    where: { id: companyId },
    data: {
      incomeStatementSetAt: setAt,
      incomeStatementStartAt: startAt,
      incomeStatementOpeningsUpdatedAt: setAt,
      incomeStatementCashOnHandCents: cashOnHandCents,
      incomeStatementReserveCents: reserveCents,
      incomeStatementOpeningInventoryCents: openingInventoryCents,
      incomeStatementArCents: arCents,
      incomeStatementApCents: apCents,
      incomeStatementLoanCents: loanCents,
      incomeStatementVatCents: vatCents,
    },
  });

  try {
    await postOpeningBalances({
      companyId,
      cash: cashOnHandCents,
      inventory: openingInventoryCents,
      reserve: reserveCents,
      ar: arCents,
      ap: apCents,
      loan: loanCents,
      vat: vatCents,
      date: startAt,
      actorUserId: user.id,
    });
    await voidPreStartLedgers(companyId, user.id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not post opening balances" };
  }

  revalidatePath("/financial-reports");
  return {
    ok: true as const,
    startLabel: formatAppMonthYear(startAt),
    openingInventoryCents,
  };
}

export async function updateOpeningBalances(input: {
  cashOnHand: number;
  reserveEscrow: number;
  accountsReceivable?: number;
  accountsPayable?: number;
  loanPrincipal?: number;
  vatPayable?: number;
}) {
  const { companyId, company, user } = await requireCompany();
  const setup = incomeStatementSetupFromCompany(company);
  if (!setup) {
    return { error: "Set the income statement before updating opening balances" };
  }

  let cashOnHandCents: number;
  let reserveCents: number;
  let arCents: number;
  let apCents: number;
  let loanCents: number;
  let vatCents: number;
  try {
    cashOnHandCents = nonNegCents(input.cashOnHand);
    reserveCents = nonNegCents(input.reserveEscrow);
    arCents = nonNegCents(input.accountsReceivable);
    apCents = nonNegCents(input.accountsPayable);
    loanCents = nonNegCents(input.loanPrincipal);
    vatCents = nonNegCents(input.vatPayable);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid opening amounts" };
  }

  const openingsUpdatedAt = new Date();
  await prisma.company.update({
    where: { id: companyId },
    data: {
      incomeStatementCashOnHandCents: cashOnHandCents,
      incomeStatementReserveCents: reserveCents,
      incomeStatementArCents: arCents,
      incomeStatementApCents: apCents,
      incomeStatementLoanCents: loanCents,
      incomeStatementVatCents: vatCents,
      incomeStatementOpeningsUpdatedAt: openingsUpdatedAt,
    },
  });

  try {
    await postOpeningBalances({
      companyId,
      cash: cashOnHandCents,
      inventory: company.incomeStatementOpeningInventoryCents,
      reserve: reserveCents,
      ar: arCents,
      ap: apCents,
      loan: loanCents,
      vat: vatCents,
      date: setup.startAt,
      actorUserId: user.id,
    });
    await voidPreStartLedgers(companyId, user.id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not post opening balances" };
  }

  revalidatePath("/financial-reports");
  return { ok: true as const };
}

export async function emailIncomeStatement(input: {
  year: number;
  month: number;
  toEmail: string;
}) {
  const { companyId, company } = await requireCompany();
  if (!incomeStatementSetupFromCompany(company)) {
    return { error: "Set the income statement before emailing it" };
  }
  const to = String(input.toEmail || "").trim().toLowerCase();
  if (!isValidEmail(to)) return { error: "Enter a valid email address" };

  const monthIndex = Math.max(0, Math.min(11, input.month - 1));
  const yearly = await fetchMonthlyIncomeStatement(
    companyId,
    input.year,
    receiptHeaderText(company),
  );
  const single = extractSingleMonth(yearly, monthIndex);
  const html = buildIncomeStatementHtml({
    businessName: single.businessName,
    monthLabel: INCOME_STATEMENT_MONTHS[monthIndex] ?? single.monthLabel,
    year: single.year,
    rows: single.rows.map((r) => ({ label: r.label, amount: r.amount, kind: r.kind })),
  });

  const sent = await sendEmail({
    to,
    subject: `Income Statement — ${single.monthLabel} ${single.year}`,
    html,
    text: `Income statement for ${single.monthLabel} ${single.year} from ${single.businessName}`,
  });
  if (!sent.ok) return { error: sent.error || "Could not send email" };

  return { ok: true as const, to };
}

export async function saveMoneyMixPlan(plan: MoneyMixPlan) {
  const { companyId } = await requireCompany();
  const total =
    plan.expenses + plan.materials + plan.growth + plan.reserve + plan.drawings;
  if (Math.abs(total - 100) > 0.01) {
    return { error: "Percentages must add up to 100%" };
  }

  await prisma.company.update({
    where: { id: companyId },
    data: {
      moneyMixExpensesPct: plan.expenses,
      moneyMixMaterialsPct: plan.materials,
      moneyMixGrowthPct: plan.growth,
      moneyMixReservePct: plan.reserve,
      moneyMixDrawingsPct: plan.drawings,
    },
  });

  revalidatePath("/financial-reports");
  return { ok: true as const };
}

export async function closeAccountingPeriodAction(periodKey: string) {
  const { companyId, user } = await requireCompany();
  try {
    await closeAccountingPeriod({
      companyId,
      periodKey: String(periodKey || "").trim(),
      closedBy: user.id,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not close period" };
  }
  revalidatePath("/financial-reports");
  return { ok: true as const };
}

export async function reopenAccountingPeriodAction(periodKey: string) {
  const { companyId, user } = await requireCompany();
  try {
    await reopenAccountingPeriod({
      companyId,
      periodKey: String(periodKey || "").trim(),
      reopenedBy: user.id,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not reopen period" };
  }
  revalidatePath("/financial-reports");
  return { ok: true as const };
}
