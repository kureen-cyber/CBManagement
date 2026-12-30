"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { IncomeStatementYearSelector } from "@/components/IncomeStatementYearSelector";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function GlPnlMonthSelector({
  year,
  years,
  month,
}: {
  year: number;
  years: number[];
  month: number;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  return (
    <div className="row no-print" style={{ gap: "0.75rem", flexWrap: "wrap", alignItems: "end" }}>
      <IncomeStatementYearSelector year={year} years={years} />
      <label className="field" style={{ maxWidth: 180, margin: 0, fontSize: "0.78rem" }}>
        Month
        <select
          value={month}
          onChange={(e) => {
            const params = new URLSearchParams(searchParams.toString());
            params.set("section", "income");
            params.set("month", e.target.value);
            params.set("year", String(year));
            router.replace(`/financial-reports?${params.toString()}`);
          }}
        >
          {MONTHS.map((label, i) => (
            <option key={label} value={i + 1}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
