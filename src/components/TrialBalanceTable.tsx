import { formatTTD, fromCents } from "@/lib/money";
import type { TrialBalanceRow } from "@/lib/ledger";
import { ExcelExportButton } from "@/components/ExcelExportButton";

export function TrialBalanceTable({
  rows,
  totalDebit,
  totalCredit,
  balanced,
  asOfLabel,
  businessName,
}: {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
  asOfLabel: string;
  businessName: string;
}) {
  return (
    <div className="stack income-statement">
      <div className="income-statement-header">
        <div className="row" style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="income-statement-business">{businessName}</div>
          <ExcelExportButton
            filename={`cbmanagement-trial-balance-${asOfLabel}`}
            sheetName="Trial balance"
            headers={["Code", "Account", "Type", "Debit (TTD)", "Credit (TTD)"]}
            rows={[
              ...rows
                .filter((r) => r.debit > 0 || r.credit > 0)
                .map((r) => [r.code, r.name, r.type, fromCents(r.debit), fromCents(r.credit)]),
              ["", "Totals", "", fromCents(totalDebit), fromCents(totalCredit)],
            ]}
          />
        </div>
        <h3 style={{ margin: "0.35rem 0 0" }}>Trial Balance</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          As at {asOfLabel}
        </p>
      </div>

      <div className="table-wrap">
        <table className="data income-statement-table list-dense">
          <thead>
            <tr>
              <th>Code</th>
              <th>Account</th>
              <th style={{ textAlign: "right" }}>Debit</th>
              <th style={{ textAlign: "right" }}>Credit</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .filter((r) => r.debit > 0 || r.credit > 0)
              .map((r) => (
                <tr key={r.code}>
                  <td>{r.code}</td>
                  <td>
                    {r.name}
                    <span className="muted" style={{ marginLeft: "0.4rem", fontSize: "0.75rem" }}>
                      {r.type}
                    </span>
                  </td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {r.debit ? formatTTD(r.debit) : ""}
                  </td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {r.credit ? formatTTD(r.credit) : ""}
                  </td>
                </tr>
              ))}
            <tr className="income-statement-total">
              <td colSpan={2}>Totals</td>
              <td className="money" style={{ textAlign: "right" }}>
                {formatTTD(totalDebit)}
              </td>
              <td className="money" style={{ textAlign: "right" }}>
                {formatTTD(totalCredit)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p className={balanced ? "muted" : undefined} style={{ margin: 0, fontSize: "0.85rem" }}>
        {balanced
          ? "Debits equal credits."
          : "Trial balance is out of balance — investigate posted journals before closing the period."}
      </p>
    </div>
  );
}
