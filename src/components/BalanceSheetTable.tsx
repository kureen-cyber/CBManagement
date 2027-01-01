import { formatTTD, fromCents } from "@/lib/money";
import type { BalanceSheet, BalanceSheetLine } from "@/lib/balance-sheet";
import { ExcelExportButton } from "@/components/ExcelExportButton";

function renderLines(lines: BalanceSheetLine[]) {
  return lines.map((row) => {
    if (row.kind === "section") {
      return (
        <tr key={row.id} className="income-statement-section">
          <td colSpan={2}>
            <strong>{row.label}</strong>
          </td>
        </tr>
      );
    }
    return (
      <tr key={row.id} className={row.kind === "total" ? "income-statement-total" : undefined}>
        <td style={{ paddingLeft: row.indent ? "1.25rem" : 0 }}>{row.label}</td>
        <td className="money" style={{ textAlign: "right" }}>
          {formatTTD(row.amount)}
        </td>
      </tr>
    );
  });
}

export function BalanceSheetTable({
  sheet,
  footnote,
  balanced,
}: {
  sheet: BalanceSheet;
  footnote?: string;
  balanced?: boolean;
}) {
  return (
    <div className="stack income-statement">
      <div className="income-statement-header">
        <div className="row" style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="income-statement-business">{sheet.businessName}</div>
          <ExcelExportButton
            filename={`cbmanagement-balance-sheet-${sheet.asOfLabel}`}
            sheetName="Balance sheet"
            headers={["Section", "Kind", "Line", "Amount (TTD)"]}
            rows={[
              ...sheet.assets.map((row) => ["Assets", row.kind, row.label, row.kind === "section" ? "" : fromCents(row.amount)]),
              ...sheet.liabilities.map((row) => ["Liabilities", row.kind, row.label, row.kind === "section" ? "" : fromCents(row.amount)]),
              ...sheet.equity.map((row) => ["Equity", row.kind, row.label, row.kind === "section" ? "" : fromCents(row.amount)]),
            ]}
          />
        </div>
        <h3 style={{ margin: "0.35rem 0 0" }}>Balance Sheet</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          As at {sheet.asOfLabel}
        </p>
      </div>

      <div className="table-wrap">
        <table className="data income-statement-table list-dense">
          <thead>
            <tr>
              <th>Line</th>
              <th style={{ textAlign: "right" }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {renderLines(sheet.assets)}
            <tr>
              <td colSpan={2} style={{ height: "0.75rem" }} />
            </tr>
            {renderLines(sheet.liabilities)}
            <tr>
              <td colSpan={2} style={{ height: "0.75rem" }} />
            </tr>
            {renderLines(sheet.equity)}
          </tbody>
        </table>
      </div>

      {balanced === false ? (
        <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--danger, #b91c1c)" }}>
          This sheet does not balance. Assets should equal liabilities plus equity.
        </p>
      ) : null}
      <p className="muted" style={{ margin: 0, fontSize: "0.78rem" }}>
        {footnote ||
          "Cash from bank ledger; receivables and payables from open balances; inventory total is on-hand quantity × unit cost for variants and for items without variants. Owner's equity is the balancing figure (assets − liabilities)."}
      </p>
    </div>
  );
}
