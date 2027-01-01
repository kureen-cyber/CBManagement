import { fromCents } from "@/lib/money";
import type { VariableOption } from "@/lib/product-variables";
import type { ExcelCell } from "@/lib/excel-export";

export const INVENTORY_TEMPLATE_HEADERS = [
  "Name",
  "SKU",
  "Category",
  "Unit",
  "Unit cost (TTD)",
  "Unit price (TTD)",
  "Variable price (yes/no)",
  "Service (yes/no)",
  "Track stock (yes/no)",
  "Stock qty",
  "Min stock",
  "Variant name",
  "Option label",
  "Option SKU",
  "Option qty",
  "Option unit cost (TTD)",
  "Option unit price (TTD)",
  "Option min stock",
  "Option optimal stock",
] as const;

export type InventoryWorkbookProduct = {
  name: string;
  sku: string | null;
  category: string;
  unit: string;
  unitCost: number;
  unitPrice: number;
  variablePrice?: boolean;
  stockQty: number;
  minStock: number;
  trackStock: boolean;
  isService: boolean;
  variables?: { name: string; options: VariableOption[] }[];
};

function yn(value: boolean): string {
  return value ? "yes" : "no";
}

function dollars(cents: number | null | undefined): number | "" {
  if (cents == null || cents <= 0) return "";
  return fromCents(cents);
}

export function inventoryProductsToRows(products: InventoryWorkbookProduct[]): ExcelCell[][] {
  const rows: ExcelCell[][] = [];
  for (const p of products) {
    const firstVar = p.variables?.[0];
    const options = firstVar?.options?.length ? firstVar.options : [];
    if (options.length) {
      options.forEach((o, i) => {
        rows.push([
          i === 0 ? p.name : "",
          i === 0 ? p.sku || "" : "",
          i === 0 ? p.category : "",
          i === 0 ? p.unit : "",
          i === 0 ? fromCents(p.unitCost) : "",
          i === 0 ? (p.variablePrice ? "" : fromCents(p.unitPrice)) : "",
          i === 0 ? yn(Boolean(p.variablePrice)) : "",
          i === 0 ? yn(p.isService) : "",
          i === 0 ? yn(p.trackStock) : "",
          i === 0 ? p.stockQty : "",
          i === 0 ? p.minStock : "",
          firstVar?.name || "",
          o.label,
          o.sku || "",
          o.qty,
          dollars(o.unitCost),
          dollars(o.unitPrice),
          o.minStock && o.minStock > 0 ? o.minStock : "",
          o.optimalStock && o.optimalStock > 0 ? o.optimalStock : "",
        ]);
      });
    } else {
      rows.push([
        p.name,
        p.sku || "",
        p.category,
        p.unit,
        fromCents(p.unitCost),
        p.variablePrice ? "" : fromCents(p.unitPrice),
        yn(Boolean(p.variablePrice)),
        yn(p.isService),
        yn(p.trackStock),
        p.isService ? "" : p.stockQty,
        p.isService ? "" : p.minStock,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    }
  }
  return rows;
}
