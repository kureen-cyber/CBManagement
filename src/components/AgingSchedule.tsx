import { formatTTD, fromCents } from "@/lib/money";
import { formatAppDate } from "@/lib/timezone";
import { AGE_BUCKETS, type AgeBucketId, type AgedRow } from "@/lib/aging";
import { ExcelExportButton } from "@/components/ExcelExportButton";

export function AgingSchedule({
  title,
  rows,
  totals,
}: {
  title: string;
  rows: AgedRow[];
  totals: Record<AgeBucketId, number>;
}) {
  const grand = Object.values(totals).reduce((s, n) => s + n, 0);
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>{title}</h3>
        <ExcelExportButton
          filename={`cbmanagement-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
          sheetName={title.slice(0, 31)}
          headers={["Reference", "Name", "Due", ...AGE_BUCKETS.map((b) => b.label), "Amount (TTD)"]}
          rows={rows.map((r) => [
            r.reference,
            r.label,
            formatAppDate(r.dueDate),
            ...AGE_BUCKETS.map((b) => (r.bucket === b.id ? fromCents(r.amount) : "")),
            fromCents(r.amount),
          ])}
        />
      </div>
      <div className="table-wrap">
        <table className="data list-dense">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Name</th>
              <th>Due</th>
              {AGE_BUCKETS.map((b) => (
                <th key={b.id} style={{ textAlign: "right" }}>
                  {b.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.reference}</td>
                  <td>{r.label}</td>
                  <td>{formatAppDate(r.dueDate)}</td>
                  {AGE_BUCKETS.map((b) => (
                    <td key={b.id} className="money" style={{ textAlign: "right" }}>
                      {r.bucket === b.id ? formatTTD(r.amount) : ""}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={3 + AGE_BUCKETS.length} className="muted">
                  None outstanding
                </td>
              </tr>
            )}
            <tr className="income-statement-total">
              <td colSpan={3}>Total {formatTTD(grand)}</td>
              {AGE_BUCKETS.map((b) => (
                <td key={b.id} className="money" style={{ textAlign: "right" }}>
                  {formatTTD(totals[b.id])}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
