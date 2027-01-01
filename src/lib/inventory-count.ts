import { prisma } from "@/lib/prisma";
import {
  parseVariableOptions,
  effectiveProductUnitCost,
  hasOptionStock,
} from "@/lib/product-variables";

export type InventoryCountRow = {
  id: string;
  name: string;
  sku: string;
  variant: string;
  systemQty: number;
  unitCost: number;
  systemValue: number;
};

export async function fetchInventoryCountWorksheet(companyId: string): Promise<{
  rows: InventoryCountRow[];
  totalValue: number;
}> {
  const products = await prisma.product.findMany({
    where: { companyId, trackStock: true, isService: false },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
    orderBy: { name: "asc" },
  });

  const rows: InventoryCountRow[] = [];
  for (const p of products) {
    const variables = p.variables.map((v) => ({
      name: v.name,
      options: parseVariableOptions(v.options),
    }));
    if (hasOptionStock(variables)) {
      for (const v of variables) {
        for (const opt of v.options) {
          const qty = Math.max(0, Number(opt.qty) || 0);
          const unitCost =
            opt.unitCost && opt.unitCost > 0
              ? opt.unitCost
              : effectiveProductUnitCost(p, variables);
          rows.push({
            id: `${p.id}:${v.name}:${opt.label}`,
            name: p.name,
            sku: opt.sku || p.sku || "",
            variant: `${v.name}: ${opt.label}`,
            systemQty: qty,
            unitCost,
            systemValue: Math.round(unitCost * qty),
          });
        }
      }
    } else {
      const qty = Math.max(0, p.stockQty);
      const unitCost = effectiveProductUnitCost(p, variables);
      rows.push({
        id: p.id,
        name: p.name,
        sku: p.sku || "",
        variant: "",
        systemQty: qty,
        unitCost,
        systemValue: Math.round(unitCost * qty),
      });
    }
  }

  return {
    rows,
    totalValue: rows.reduce((s, r) => s + r.systemValue, 0),
  };
}
