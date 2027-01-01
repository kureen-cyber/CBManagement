import { formatTTD } from "@/lib/money";
import { formatAppDate } from "@/lib/timezone";
import { AGE_BUCKETS, type AgeBucketId, type AgedRow } from "@/lib/aging";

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
      <h3 style={{ margin: 0 }}>{title}</h3>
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
