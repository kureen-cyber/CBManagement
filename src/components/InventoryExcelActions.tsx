"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { importInventoryFromExcel } from "@/app/actions";
import { downloadExcel } from "@/lib/excel-export";
import {
  INVENTORY_TEMPLATE_HEADERS,
  inventoryProductsToRows,
  type InventoryWorkbookProduct,
} from "@/lib/inventory-workbook";

export function InventoryExcelActions({
  products,
}: {
  products: InventoryWorkbookProduct[];
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function downloadTemplate() {
    downloadExcel({
      filename: "cbmanagement-inventory-template.xlsx",
      sheetName: "Inventory",
      headers: [...INVENTORY_TEMPLATE_HEADERS],
      rows: inventoryProductsToRows(products),
    });
  }

  function onFile(file: File | undefined) {
    if (!file) return;
    const fd = new FormData();
    fd.set("file", file);
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await importInventoryFromExcel(fd);
      if (fileRef.current) fileRef.current.value = "";
      if (result && "error" in result && result.error) {
        setError(result.error);
        return;
      }
      if (result && "created" in result) {
        const parts = [
          result.created ? `${result.created} created` : null,
          result.updated ? `${result.updated} updated` : null,
        ].filter(Boolean);
        setMessage(parts.length ? `Imported — ${parts.join(", ")}.` : "No changes applied.");
        const importErrors = result.errors ?? [];
        if (importErrors.length) {
          setError(importErrors.slice(0, 5).join(" · "));
        }
        router.refresh();
      }
    });
  }

  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={downloadTemplate}>
          Download Excel template
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={pending}
          onClick={() => fileRef.current?.click()}
        >
          {pending ? "Uploading…" : "Upload Excel"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          hidden
          onChange={(e) => onFile(e.target.files?.[0])}
        />
      </div>
      <p className="muted" style={{ margin: 0, fontSize: "0.78rem" }}>
        The template lists every inventory field used in the app. Fill rows (and extra variant rows
        under the same item), then upload to create or update items.
      </p>
      {message ? (
        <div className="badge badge-ok" style={{ alignSelf: "flex-start" }}>
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="badge badge-danger" style={{ alignSelf: "flex-start" }}>
          {error}
        </div>
      ) : null}
    </div>
  );
}
