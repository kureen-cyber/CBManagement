"use client";

import { ExcelExportButton } from "@/components/ExcelExportButton";
import { fromCents } from "@/lib/money";
import type { CustomerLoyaltyData } from "@/lib/customer-loyalty";
import type { SalesVolumePatterns } from "@/lib/sales-volume-patterns";

export function AnalyticsExcelExport({
  periodLabel,
  loyalty,
  salesVolume,
  summary,
}: {
  periodLabel: string;
  loyalty: CustomerLoyaltyData;
  salesVolume: SalesVolumePatterns;
  summary: {
    income: number;
    expenses: number;
    profit: number;
    grossSales: number;
    refunds: number;
    netSales: number;
    invoiceCount: number;
    jobCount: number;
    quotationCount: number;
    expenseCount: number;
    paymentCount: number;
  };
}) {
  const slug = periodLabel.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  return (
    <ExcelExportButton
      label="Download Excel"
      filename={`cbmanagement-analytics-${slug || "period"}`}
      sheets={[
        {
          name: "Period summary",
          headers: ["Metric", "Value"],
          rows: [
            ["Cash received (TTD)", fromCents(summary.income)],
            ["Incoming payments", summary.paymentCount],
            ["Expenses (TTD)", fromCents(summary.expenses)],
            ["Expense entries", summary.expenseCount],
            ["Net cash flow (TTD)", fromCents(summary.profit)],
            ["Gross sales (TTD)", fromCents(summary.grossSales)],
            ["Refunds (TTD)", fromCents(summary.refunds)],
            ["POS net sales (TTD)", fromCents(summary.netSales)],
            ["Invoices", summary.invoiceCount],
            ["Jobs created", summary.jobCount],
            ["Quotations", summary.quotationCount],
          ],
        },
        {
          name: "Customer loyalty",
          headers: ["Segment", "Customers", "Notes"],
          rows: [
            ...loyalty.slices.map((s) => [s.label, s.count, s.description]),
            ["Customers with visits", loyalty.customersWithVisits, ""],
            ["Total visits", loyalty.totalVisits, ""],
            ["Repeat rate %", loyalty.repeatRatePct, ""],
            ["POS visits", loyalty.breakdown.posVisits, ""],
            ["Quotations", loyalty.breakdown.quotations, ""],
            ["Jobs", loyalty.breakdown.jobs, ""],
          ],
        },
        {
          name: "Sales by weekday",
          headers: ["Weekday", "Receipts", "Amount (TTD)"],
          rows: salesVolume.byWeekday.map((b) => [b.label, b.count, fromCents(b.amount)]),
        },
        {
          name: "Sales by hour",
          headers: ["Hour", "Receipts", "Amount (TTD)"],
          rows: salesVolume.byHour.map((b) => [b.label, b.count, fromCents(b.amount)]),
        },
        {
          name: "Sales by customer",
          headers: ["Customer", "Receipts", "Amount (TTD)"],
          rows: salesVolume.byCustomer.map((b) => [b.label, b.count, fromCents(b.amount)]),
        },
      ]}
    />
  );
}
