"use client";

import { downloadExcel, type ExcelCell, type ExcelSheet } from "@/lib/excel-export";

export function ExcelExportButton({
  filename,
  sheetName,
  headers,
  rows,
  sheets,
  label = "Download Excel",
}: {
  filename: string;
  sheetName?: string;
  headers?: string[];
  rows?: ExcelCell[][];
  sheets?: ExcelSheet[];
  label?: string;
}) {
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm no-print"
      onClick={() =>
        downloadExcel({
          filename,
          sheetName,
          headers,
          rows,
          sheets,
        })
      }
      aria-label={label}
    >
      {label}
    </button>
  );
}
