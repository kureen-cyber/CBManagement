import { INVENTORY_TEMPLATE_HEADERS } from "@/lib/inventory-workbook";
import { parseSpreadsheet } from "@/lib/excel-parse";
import { toCents } from "@/lib/money";
import type { ProductVariableDef, VariableOption } from "@/lib/product-variables";

export type InventoryImportRow = {
  name: string;
  sku: string;
  category: string;
  unit: string;
  unitCostCents: number;
  unitPriceCents: number;
  variablePrice: boolean;
  isService: boolean;
  trackStock: boolean;
  stockQty: number;
  minStock: number;
  variables: ProductVariableDef[];
};

function normHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const HEADER_ALIASES: Record<string, string> = {
  name: "name",
  item: "name",
  "item name": "name",
  product: "name",
  sku: "sku",
  category: "category",
  unit: "unit",
  "unit cost ttd": "unitCost",
  "unit cost": "unitCost",
  cost: "unitCost",
  "unit price ttd": "unitPrice",
  "unit price": "unitPrice",
  price: "unitPrice",
  "variable price yes no": "variablePrice",
  "variable price": "variablePrice",
  "service yes no": "isService",
  service: "isService",
  "track stock yes no": "trackStock",
  "track stock": "trackStock",
  "stock qty": "stockQty",
  stock: "stockQty",
  "opening stock": "stockQty",
  "min stock": "minStock",
  "variant name": "variantName",
  variable: "variantName",
  "option label": "optionLabel",
  option: "optionLabel",
  "option sku": "optionSku",
  "option qty": "optionQty",
  "option unit cost ttd": "optionUnitCost",
  "option unit cost": "optionUnitCost",
  "option unit price ttd": "optionUnitPrice",
  "option unit price": "optionUnitPrice",
  "option min stock": "optionMinStock",
  "option optimal stock": "optionOptimalStock",
};

function parseYes(value: string | undefined): boolean | null {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return null;
  if (["yes", "y", "true", "1", "on"].includes(v)) return true;
  if (["no", "n", "false", "0", "off"].includes(v)) return false;
  return null;
}

function parseNumber(value: string | undefined): number {
  const n = Number(String(value || "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function dollarsToCents(value: string | undefined): number {
  return toCents(parseNumber(value));
}

function cell(row: string[], index: number | undefined): string {
  if (index == null) return "";
  return String(row[index] ?? "").trim();
}

export function parseInventoryWorkbook(buffer: Uint8Array, filename: string): InventoryImportRow[] {
  const grid = parseSpreadsheet(buffer, filename);
  if (!grid.length) return [];
  const header = grid[0]!.map(normHeader);
  const col: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = HEADER_ALIASES[h];
    if (key && col[key] == null) col[key] = i;
  });
  if (col.name == null) {
    throw new Error(
      `Missing Name column. Use the template headers: ${INVENTORY_TEMPLATE_HEADERS.slice(0, 4).join(", ")}…`,
    );
  }

  const products: InventoryImportRow[] = [];
  let current: InventoryImportRow | null = null;

  for (const raw of grid.slice(1)) {
    const name = cell(raw, col.name);
    const optionLabel = cell(raw, col.optionLabel);
    if (!name && !optionLabel && !cell(raw, col.sku) && !cell(raw, col.optionSku)) continue;

    if (name) {
      const isService = parseYes(cell(raw, col.isService)) === true;
      const variablePrice = parseYes(cell(raw, col.variablePrice)) === true;
      current = {
        name,
        sku: cell(raw, col.sku),
        category: cell(raw, col.category) || "General",
        unit: cell(raw, col.unit) || "each",
        unitCostCents: dollarsToCents(cell(raw, col.unitCost)),
        unitPriceCents: dollarsToCents(cell(raw, col.unitPrice)),
        variablePrice,
        isService,
        trackStock: isService ? false : parseYes(cell(raw, col.trackStock)) !== false,
        stockQty: isService ? 0 : parseNumber(cell(raw, col.stockQty)),
        minStock: isService ? 0 : parseNumber(cell(raw, col.minStock)),
        variables: [],
      };
      products.push(current);
    } else if (!current) {
      continue;
    }

    if (optionLabel) {
      const variantName = cell(raw, col.variantName) || current.variables[0]?.name || "Variant";
      const option: VariableOption = {
        label: optionLabel,
        qty: parseNumber(cell(raw, col.optionQty)),
        unitCost: dollarsToCents(cell(raw, col.optionUnitCost)),
        unitPrice: dollarsToCents(cell(raw, col.optionUnitPrice)),
        minStock: parseNumber(cell(raw, col.optionMinStock)),
        optimalStock: parseNumber(cell(raw, col.optionOptimalStock)),
        sku: cell(raw, col.optionSku),
      };
      let variable = current.variables.find((v) => v.name.toLowerCase() === variantName.toLowerCase());
      if (!variable) {
        variable = { name: variantName, options: [] };
        current.variables.push(variable);
      }
      variable.options.push(option);
    }
  }

  for (const p of products) {
    if (p.variables.length && p.stockQty === 0) {
      p.stockQty = p.variables[0]!.options.reduce((s, o) => s + (Number(o.qty) || 0), 0);
    }
    p.variablePrice = !p.isService && (p.variablePrice || p.unitPriceCents <= 0);
  }

  return products.filter((p) => p.name);
}
