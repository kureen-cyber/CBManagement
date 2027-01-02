import { formatTTD, fromCents } from "@/lib/money";
import type { GlYearlyPnlRow } from "@/lib/ledger";
import { INCOME_STATEMENT_MONTHS } from "@/lib/monthly-income-statement";
import { ExcelExportButton } from "@/components/ExcelExportButton";

export function GlYearlyIncomeStatementTable({
  businessName,
  year,
  rows,
  startMonth = 1,
}: {
  businessName: string;
  year: number;
  rows: GlYearlyPnlRow[];
  startMonth?: number;
}) {
  const first = Math.max(0, Math.min(11, startMonth - 1));
  const labels = INCOME_STATEMENT_MONTHS.slice(first).map((label) => `${label}-${String(year).slice(-2)}`);
  const colSpan = labels.length + 2;

  return (
    <div className="stack income-statement" id="gl-income-statement-year">
      <div className="income-statement-header">
        <div
          className="row"
          style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}
        >
          <div className="income-statement-business">{businessName}</div>
          <ExcelExportButton
            filename={`cbmanagement-income-statement-${year}`}
            sheetName="Income statement"
            headers={["Kind", "Line", ...labels, "Total (TTD)"]}
            rows={rows.map((row) => [
              row.kind,
              row.label,
              ...(row.kind === "section"
                ? labels.map(() => "")
                : (row.months || []).slice(first).map((cents) => fromCents(cents))),
              row.kind === "section" ? "" : fromCents(row.total ?? 0),
            ])}
          />
        </div>
        <h3>Income Statement — {year}</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          Posted general ledger (accrual), full year
        </p>
      </div>

      <div className="table-wrap income-statement-scroll">
        <table className="data income-statement-table">
          <thead>
            <tr>
              <th className="income-statement-label-col">Line</th>
              {labels.map((label) => (
                <th key={label} className="income-statement-month">
                  {label}
                </th>
              ))}
              <th className="income-statement-month">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) =>
              row.kind === "section" ? (
                <tr key={row.id} className="income-statement-section">
                  <td colSpan={colSpan}>
                    <strong>{row.label}</strong>
                  </td>
                </tr>
              ) : (
                <tr
                  key={row.id}
                  className={row.kind === "total" ? "income-statement-total" : undefined}
                >
                  <td>{row.label}</td>
                  {(row.months || []).slice(first).map((cents, i) => (
                    <td key={`${row.id}-${i}`} className="money">
                      {formatTTD(cents)}
                    </td>
                  ))}
                  <td className="money">{formatTTD(row.total ?? 0)}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
