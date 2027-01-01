import { formatTTD, fromCents } from "@/lib/money";
import type { InventoryCountRow } from "@/lib/inventory-count";
import { ExcelExportButton } from "@/components/ExcelExportButton";

export function InventoryCountWorksheet({
  rows,
  totalValue,
  businessName,
}: {
  rows: InventoryCountRow[];
  totalValue: number;
  businessName: string;
}) {
  return (
    <div className="stack income-statement" id="inventory-count-worksheet">
      <div className="income-statement-header">
        <div className="row" style={{ justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="income-statement-business">{businessName}</div>
          <ExcelExportButton
            filename="cbmanagement-inventory-count"
            sheetName="Inventory count"
            headers={[
              "Item",
              "SKU",
              "Variant",
              "System qty",
              "Unit cost (TTD)",
              "System value (TTD)",
              "Counted qty",
              "Variance",
            ]}
            rows={[
              ...rows.map((r) => [
                r.name,
                r.sku,
                r.variant,
                r.systemQty,
                fromCents(r.unitCost),
                fromCents(r.systemValue),
                "",
                "",
              ]),
              ["System inventory value", "", "", "", "", fromCents(totalValue), "", ""],
            ]}
          />
        </div>
        <h3 style={{ margin: "0.35rem 0 0" }}>Inventory count worksheet</h3>
        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.88rem" }}>
          Write physical counts, then compare to system quantity. This sheet does not post
          journals.
        </p>
      </div>
      <div className="table-wrap">
        <table className="data list-dense">
          <thead>
            <tr>
              <th>Item</th>
              <th>SKU</th>
              <th>Variant</th>
              <th style={{ textAlign: "right" }}>System qty</th>
              <th style={{ textAlign: "right" }}>Unit cost</th>
              <th style={{ textAlign: "right" }}>System value</th>
              <th>Counted qty</th>
              <th>Variance</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>{r.sku}</td>
                  <td>{r.variant}</td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {r.systemQty}
                  </td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {formatTTD(r.unitCost)}
                  </td>
                  <td className="money" style={{ textAlign: "right" }}>
                    {formatTTD(r.systemValue)}
                  </td>
                  <td style={{ minWidth: "4rem", borderBottom: "1px solid var(--line)" }} />
                  <td style={{ minWidth: "4rem", borderBottom: "1px solid var(--line)" }} />
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8} className="muted">
                  No tracked stock items
                </td>
              </tr>
            )}
            <tr className="income-statement-total">
              <td colSpan={5}>System inventory value</td>
              <td className="money" style={{ textAlign: "right" }}>
                {formatTTD(totalValue)}
              </td>
              <td colSpan={2} />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: "0.78rem", margin: 0 }}>
        Print this sheet for the physical count, then adjust stock in Inventory if counts differ.
      </p>
    </div>
  );
}
