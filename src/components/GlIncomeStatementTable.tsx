import { formatTTD, fromCents } from "@/lib/money";
import type { GlPnlRow } from "@/lib/ledger";
import { ExcelExportButton } from "@/components/ExcelExportButton";

export function GlIncomeStatementTable({
  businessName,
  monthLabel,
  rows,
}: {
  businessName: string;
  monthLabel: string;
  rows: GlPnlRow[];
}) {
  return (
    <div className="stack income-statement" id="gl-income-statement">
      <div className="income-statement-header">
        <div className="row" style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="income-statement-business">{businessName}</div>
          <ExcelExportButton
            filename={`cbmanagement-income-statement-${monthLabel}`}
            sheetName="Income statement"
            headers={["Kind", "Line", "Amount (TTD)"]}
            rows={rows.map((row) => [
              row.kind,
              row.label,
              row.kind === "section" ? "" : fromCents(row.amount),
            ])}
          />
        </div>
        <h3>Income Statement — {monthLabel}</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          Posted general ledger (accrual)
        </p>
      </div>

      <div className="table-wrap">
        <table className="data income-statement-table">
          <thead>
            <tr>
              <th>Line</th>
              <th style={{ textAlign: "right" }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) =>
              row.kind === "section" ? (
                <tr key={row.id} className="income-statement-section">
                  <td colSpan={2}>
                    <strong>{row.label}</strong>
                  </td>
                </tr>
              ) : (
                <tr
                  key={row.id}
                  className={row.kind === "total" ? "income-statement-total" : undefined}
                >
                  <td>{row.label}</td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {formatTTD(row.amount)}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
