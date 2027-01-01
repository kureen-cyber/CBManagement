import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCompany } from "@/lib/company";
import { parseVariableOptions } from "@/lib/product-variables";
import { appTodayIsoDate } from "@/lib/timezone";
import { buildExcelBytes } from "@/lib/excel-export";
import { INVENTORY_TEMPLATE_HEADERS, inventoryProductsToRows } from "@/lib/inventory-workbook";

export const dynamic = "force-dynamic";

/** Excel export of stock inventory, one row per item or variable option. */
export async function GET() {
  const { companyId } = await requireCompany();
  const products = await prisma.product.findMany({
    where: { companyId, isService: false },
    orderBy: { name: "asc" },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
  });

  const rows = inventoryProductsToRows(
    products.map((p) => ({
      name: p.name,
      sku: p.sku,
      category: p.category,
      unit: p.unit,
      unitCost: p.unitCost,
      unitPrice: p.unitPrice,
      variablePrice: p.variablePrice,
      stockQty: p.stockQty,
      minStock: p.minStock,
      trackStock: p.trackStock,
      isService: p.isService,
      variables: p.variables.map((v) => ({
        name: v.name,
        options: parseVariableOptions(v.options),
      })),
    })),
  );

  const bytes = buildExcelBytes({
    sheetName: "Inventory",
    headers: [...INVENTORY_TEMPLATE_HEADERS],
    rows,
  });
  const filename = `cbmanagement-stock-${appTodayIsoDate()}.xlsx`;

  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
