import { formatTTD } from "@/lib/money";
import { formatAppDate } from "@/lib/timezone";

type JournalRow = {
  id: string;
  date: Date;
  memo: string;
  sourceType: string;
  reversed: boolean;
  debit: number;
  credit: number;
  lines: { id: string; code: string; name: string; debit: number; credit: number }[];
};

export function JournalRegisterTable({
  entries,
  businessName,
}: {
  entries: JournalRow[];
  businessName: string;
}) {
  return (
    <div className="stack income-statement" id="journal-register">
      <div className="income-statement-header">
        <div className="income-statement-business">{businessName}</div>
        <h3 style={{ margin: "0.35rem 0 0" }}>Journal register</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          Current posted journals, newest first. Reversed entries are kept in the ledger but hidden
          here.
        </p>
      </div>
      {entries.length ? (
        <div className="stack" style={{ gap: "1rem" }}>
          {entries.map((e) => (
            <div key={e.id} className="table-wrap">
              <p style={{ margin: "0 0 0.35rem", fontSize: "0.88rem" }}>
                <strong>{formatAppDate(e.date)}</strong> · {e.memo}
                <span className="muted"> · {e.sourceType}</span>
                {e.reversed ? <span className="muted"> · reversed</span> : null}
              </p>
              <table className="data income-statement-table list-dense">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th style={{ textAlign: "right" }}>Debit</th>
                    <th style={{ textAlign: "right" }}>Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {e.lines.map((l) => (
                    <tr key={l.id}>
                      <td>
                        {l.code} {l.name}
                      </td>
                      <td className="money" style={{ textAlign: "right" }}>
                        {l.debit ? formatTTD(l.debit) : ""}
                      </td>
                      <td className="money" style={{ textAlign: "right" }}>
                        {l.credit ? formatTTD(l.credit) : ""}
                      </td>
                    </tr>
                  ))}
                  <tr className="income-statement-total">
                    <td>Totals</td>
                    <td className="money" style={{ textAlign: "right" }}>
                      {formatTTD(e.debit)}
                    </td>
                    <td className="money" style={{ textAlign: "right" }}>
                      {formatTTD(e.credit)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">No journals posted yet.</p>
      )}
    </div>
  );
}
