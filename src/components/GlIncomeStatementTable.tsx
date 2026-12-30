import { formatTTD } from "@/lib/money";
import type { GlPnlRow } from "@/lib/ledger";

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
        <div className="income-statement-business">{businessName}</div>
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
