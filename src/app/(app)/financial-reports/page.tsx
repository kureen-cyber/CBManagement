import { Suspense } from "react";
import { requireCompany } from "@/lib/company";
import { prisma } from "@/lib/prisma";
import { receiptHeaderText } from "@/lib/settings";
import {
  incomeStatementSetupFromCompany,
  snapshotOpeningInventoryCents,
} from "@/lib/monthly-income-statement";
import { fetchBankLedger } from "@/lib/bank-ledger";
import {
  fetchClosedPeriods,
  fetchGlBalanceSheet,
  fetchGlIncomeStatement,
  fetchGlIncomeStatementYear,
  fetchJournalRegister,
  fetchTrialBalance,
} from "@/lib/ledger";
import { fetchInventoryCountWorksheet } from "@/lib/inventory-count";
import { fetchOutstandingReceivables } from "@/lib/receivables";
import { fetchOutstandingPayables } from "@/lib/payables";
import { addToAgeTotals, emptyAgeTotals, type AgedRow } from "@/lib/aging";
import { ensureLedgerBackfilled } from "@/lib/ledger-backfill";
import {
  actualSpendingMix,
  planFromCompany,
  plannedAllocation,
} from "@/lib/money-mix";
import {
  appYearMonth,
  formatAppDateTime,
  formatAppMonthYear,
  startOfAppMonth,
} from "@/lib/timezone";
import { PageHeader, Panel } from "@/components/ui";
import { FinancialReportsHub, type FinancialSection } from "@/components/FinancialReportsHub";
import { IncomeStatementSetupForm } from "@/components/IncomeStatementSetupForm";
import { BalanceSheetTable } from "@/components/BalanceSheetTable";
import { TrialBalanceTable } from "@/components/TrialBalanceTable";
import { GlIncomeStatementTable } from "@/components/GlIncomeStatementTable";
import { GlYearlyIncomeStatementTable } from "@/components/GlYearlyIncomeStatementTable";
import { GlPnlMonthSelector } from "@/components/GlPnlMonthSelector";
import { PeriodCloseForm } from "@/components/PeriodCloseForm";
import { JournalRegisterTable } from "@/components/JournalRegisterTable";
import { AgingSchedule } from "@/components/AgingSchedule";
import { InventoryCountWorksheet } from "@/components/InventoryCountWorksheet";
import { PrintButton } from "@/components/PrintButton";
import { BankSection } from "@/components/BankSection";
import { SupplyReferenceSection } from "@/components/SupplyReferenceSection";
import { EmployeeReferenceSection } from "@/components/EmployeeReferenceSection";
import { DEFERRED_PAYMENT_LABEL } from "@/lib/receivables";

export const dynamic = "force-dynamic";

function parseYear(value: string | undefined, fallback: number) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 2000 || n > 2100) return fallback;
  return Math.trunc(n);
}

function parseMonth(value: string | undefined, fallback: number) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 12) return fallback;
  return Math.trunc(n);
}

function parseSection(value: string | undefined): FinancialSection | null {
  if (value === "supply") return "suppliers"; // legacy query param
  if (
    value === "income" ||
    value === "balance" ||
    value === "trial" ||
    value === "journals" ||
    value === "close" ||
    value === "suppliers" ||
    value === "employee" ||
    value === "bank"
  ) {
    return value;
  }
  return null;
}

async function loadSupplyReference(companyId: string) {
  const [suppliers, purchases] = await Promise.all([
    prisma.supplier.findMany({
      where: { companyId },
      orderBy: { name: "asc" },
      include: { items: { select: { unitCost: true } } },
    }),
    prisma.supplierPurchase.findMany({
      where: {
        companyId,
        NOT: {
          OR: [
            { name: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
            { notes: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
          ],
        },
      },
      include: { supplier: { select: { name: true } } },
      orderBy: { purchasedAt: "desc" },
      take: 40,
    }),
  ]);

  const supplierRows = suppliers.map((s) => ({
    id: s.id,
    name: s.name,
    itemCount: s.items.length,
    catalogValueCents: s.items.reduce((sum, i) => sum + i.unitCost, 0),
  }));

  return {
    suppliers: supplierRows,
    recentPurchases: purchases.map((p) => ({
      id: p.id,
      name: p.name,
      supplierName: p.supplier.name,
      totalCost: p.totalCost,
      purchasedAt: p.purchasedAt,
    })),
    catalogValueCents: supplierRows.reduce((s, r) => s + r.catalogValueCents, 0),
    purchaseLogTotalCents: purchases.reduce((s, p) => s + p.totalCost, 0),
  };
}

async function loadEmployeeReference(companyId: string) {
  const now = new Date();
  const monthStart = startOfAppMonth(now);

  const [employees, payslips] = await Promise.all([
    prisma.employee.findMany({
      where: { companyId },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      include: {
        timeEntries: {
          where: { date: { gte: monthStart }, clockOutAt: { not: null } },
          select: { hours: true, overtimeHours: true, hourlyRate: true },
        },
        payslips: { select: { id: true } },
      },
    }),
    prisma.employeePayslip.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { employee: { select: { firstName: true, lastName: true } } },
    }),
  ]);

  const rows = employees.map((e) => {
    const hoursThisMonth = e.timeEntries.reduce(
      (s, t) => s + t.hours + t.overtimeHours * 1.5,
      0,
    );
    const rate = e.hourlyRate;
    const forecastPayCents = Math.round(hoursThisMonth * rate);
    return {
      id: e.id,
      name: `${e.firstName} ${e.lastName}`.trim(),
      role: e.role || "",
      hourlyRate: e.hourlyRate,
      active: e.active,
      hoursThisMonth,
      forecastPayCents,
      payslipCount: e.payslips.length,
    };
  });

  return {
    employees: rows,
    forecastPayCents: rows.reduce((s, r) => s + r.forecastPayCents, 0),
    hoursThisMonth: rows.reduce((s, r) => s + r.hoursThisMonth, 0),
    recentPayslips: payslips.map((p) => ({
      id: p.id,
      employeeName: `${p.employee.firstName} ${p.employee.lastName}`.trim(),
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      grossPay: p.grossPay,
    })),
  };
}

export default async function FinancialReportsPage({
  searchParams,
}: {
  searchParams: Promise<{
    section?: string;
    year?: string;
    month?: string;
    view?: string;
    bankTab?: string;
  }>;
}) {
  const params = await searchParams;
  const { companyId, company, user } = await requireCompany();
  const businessName = receiptHeaderText(company);
  const section = parseSection(params.section);
  const setup = incomeStatementSetupFromCompany(company);
  const needsLedger =
    section === "income" ||
    section === "balance" ||
    section === "trial" ||
    section === "journals" ||
    section === "close";
  if (needsLedger) {
    try {
      await ensureLedgerBackfilled(companyId, user.id);
    } catch {
      // Keep the page usable if a historical journal cannot post; trial balance will show the gap.
    }
  }

  const now = new Date();
  const nowParts = appYearMonth(now);
  const nowYear = nowParts?.year ?? now.getFullYear();
  const nowMonth = (nowParts?.monthIndex ?? now.getMonth()) + 1;
  const statementYear = parseYear(params.year, nowYear);
  const statementMonth = parseMonth(params.month, nowMonth);
  const years = Array.from({ length: 6 }, (_, i) => nowYear - i);
  if (!years.includes(statementYear)) years.unshift(statementYear);
  const startYear = setup ? appYearMonth(setup.startAt)?.year : null;
  const startMonth = setup ? (appYearMonth(setup.startAt)?.monthIndex ?? 0) + 1 : nowMonth;
  if (startYear && !years.includes(startYear)) years.push(startYear);
  years.sort((a, b) => b - a);

  const clampedMonth =
    setup && statementYear === startYear && statementMonth < startMonth
      ? startMonth
      : statementMonth;

  const setupPreview =
    section === "income" && !setup
      ? await snapshotOpeningInventoryCents(companyId, startOfAppMonth(now), now)
      : 0;

  const incomeView = params.view === "yearly" ? "yearly" : "monthly";
  const glPnl =
    section === "income" && incomeView === "monthly"
      ? await fetchGlIncomeStatement(companyId, statementYear, clampedMonth, businessName)
      : null;
  const glYearPnl =
    section === "income" && incomeView === "yearly"
      ? await fetchGlIncomeStatementYear(companyId, statementYear, businessName)
      : null;
  const glBalance =
    section === "balance" ? await fetchGlBalanceSheet(companyId, businessName) : null;
  const trial =
    section === "trial"
      ? await fetchTrialBalance(companyId)
      : null;
  const trialAsOf = now.toLocaleDateString("en-TT", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const closePeriodDefault = `${nowYear}-${String(nowMonth).padStart(2, "0")}`;
  const journals = section === "journals" ? await fetchJournalRegister(companyId) : null;
  const closedPeriods = section === "close" ? await fetchClosedPeriods(companyId) : [];
  const countSheet =
    section === "close" ? await fetchInventoryCountWorksheet(companyId) : null;
  let arAged: { rows: AgedRow[]; totals: ReturnType<typeof emptyAgeTotals> } | null = null;
  let apAged: { rows: AgedRow[]; totals: ReturnType<typeof emptyAgeTotals> } | null = null;
  if (section === "close") {
    const [receivables, payables] = await Promise.all([
      fetchOutstandingReceivables(companyId),
      fetchOutstandingPayables(companyId),
    ]);
    const arTotals = emptyAgeTotals();
    const arRows: AgedRow[] = receivables.map((r) => {
      const dueDate = r.dueDate || r.updatedAt;
      const bucket = addToAgeTotals(arTotals, { amount: r.balance, dueDate }, now);
      return {
        id: r.id,
        label: r.customerName,
        reference: r.number,
        amount: r.balance,
        dueDate,
        bucket,
      };
    });
    const apTotals = emptyAgeTotals();
    const apRows: AgedRow[] = payables.map((p) => {
      const bucket = addToAgeTotals(apTotals, { amount: p.amount, dueDate: p.dueDate }, now);
      return {
        id: p.id,
        label: p.supplierName,
        reference: p.reference,
        amount: p.amount,
        dueDate: p.dueDate,
        bucket,
      };
    });
    arAged = { rows: arRows, totals: arTotals };
    apAged = { rows: apRows, totals: apTotals };
  }

  const bankLedger = section === "bank" ? await fetchBankLedger(companyId) : null;
  const moneyMixPlan = planFromCompany(company);
  const plannedSlices =
    bankLedger && section === "bank"
      ? plannedAllocation(Math.max(0, bankLedger.balance), moneyMixPlan)
      : [];
  const actualSlices = section === "bank" ? await actualSpendingMix(companyId) : [];

  const supplyRef = section === "suppliers" ? await loadSupplyReference(companyId) : null;
  const employeeRef = section === "employee" ? await loadEmployeeReference(companyId) : null;

  return (
    <div className="stack">
      <PageHeader
        title="Financial Reports"
        description="General ledger statements (trial balance, income statement, balance sheet, cash), plus Suppliers, Employee, and Bank for reference."
      />

      <Panel style={{ padding: "1.25rem" }}>
        <Suspense fallback={<p className="muted">Loading…</p>}>
          <FinancialReportsHub activeSection={section}>
            {section === "income" && !setup ? (
              <IncomeStatementSetupForm
                startMonthLabel={formatAppMonthYear(startOfAppMonth(now))}
                openingInventoryCents={setupPreview}
              />
            ) : null}

            {section === "income" && setup ? (
              <IncomeStatementSetupForm
                mode="update"
                startMonthLabel={formatAppMonthYear(setup.startAt)}
                openingInventoryCents={company.incomeStatementOpeningInventoryCents}
                setAtLabel={formatAppDateTime(setup.setAt)}
                openingsUpdatedAtLabel={formatAppDateTime(setup.openingsUpdatedAt)}
                defaults={{
                  cashOnHandCents: company.incomeStatementCashOnHandCents,
                  reserveCents: company.incomeStatementReserveCents,
                  arCents: company.incomeStatementArCents,
                  apCents: company.incomeStatementApCents,
                  loanCents: company.incomeStatementLoanCents,
                  vatCents: company.incomeStatementVatCents,
                }}
              />
            ) : null}

            {section === "income" && (glPnl || glYearPnl) ? (
              <div className="stack">
                {setup ? (
                  <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                    Books from {formatAppMonthYear(setup.startAt)}, set {formatAppDateTime(setup.setAt)}.
                    Opening balances last saved {formatAppDateTime(setup.openingsUpdatedAt)}. Activity
                    entered at or before the set time, or dated in a previous month, stays as history
                    and does not appear on this month. Figures below are posted journals
                    {incomeView === "yearly" ? " for the selected year" : " for the selected month"}.
                  </p>
                ) : (
                  <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                    Set opening cash, inventory, receivables, payables, loan, and VAT above so
                    the ledger starts with a complete balance sheet.
                  </p>
                )}
                <GlPnlMonthSelector
                  year={statementYear}
                  years={years}
                  month={clampedMonth}
                  view={incomeView}
                />
                {glYearPnl ? (
                  <GlYearlyIncomeStatementTable
                    businessName={glYearPnl.businessName}
                    year={glYearPnl.year}
                    rows={glYearPnl.rows}
                    startMonth={statementYear === startYear ? startMonth : 1}
                  />
                ) : glPnl ? (
                  <GlIncomeStatementTable
                    businessName={glPnl.businessName}
                    monthLabel={glPnl.monthLabel}
                    rows={glPnl.rows}
                  />
                ) : null}
              </div>
            ) : null}

            {section === "balance" && glBalance ? (
              <BalanceSheetTable
                sheet={glBalance}
                balanced={glBalance.balanced}
                footnote="Prepared from posted general ledger journals. Assets should equal liabilities plus equity (including current net income)."
              />
            ) : null}

            {section === "trial" && trial ? (
              <TrialBalanceTable
                businessName={businessName}
                asOfLabel={trialAsOf}
                rows={trial.rows}
                totalDebit={trial.totalDebit}
                totalCredit={trial.totalCredit}
                balanced={trial.balanced}
              />
            ) : null}

            {section === "journals" && journals ? (
              <div className="stack">
                <PrintButton enabled={company.receiptPrinting !== false} />
                <JournalRegisterTable businessName={businessName} entries={journals} />
              </div>
            ) : null}

            {section === "close" && countSheet && arAged && apAged ? (
              <div className="stack">
                <PrintButton enabled={company.receiptPrinting !== false} />
                <PeriodCloseForm
                  defaultPeriod={closePeriodDefault}
                  closedPeriods={closedPeriods}
                />
                <AgingSchedule title="Aged receivables" rows={arAged.rows} totals={arAged.totals} />
                <AgingSchedule title="Aged payables" rows={apAged.rows} totals={apAged.totals} />
                <InventoryCountWorksheet
                  businessName={businessName}
                  rows={countSheet.rows}
                  totalValue={countSheet.totalValue}
                />
              </div>
            ) : null}

            {section === "suppliers" && supplyRef ? (
              <SupplyReferenceSection data={supplyRef} />
            ) : null}

            {section === "employee" && employeeRef ? (
              <EmployeeReferenceSection data={employeeRef} />
            ) : null}

            {section === "bank" && bankLedger ? (
              <BankSection
                businessName={company.name}
                ledger={bankLedger}
                plan={moneyMixPlan}
                plannedSlices={plannedSlices}
                actualSlices={actualSlices}
              />
            ) : null}
          </FinancialReportsHub>
        </Suspense>
      </Panel>
    </div>
  );
}
