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
  view = "monthly",
}: {
  year: number;
  years: number[];
  month: number;
  view?: "yearly" | "monthly";
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function setView(next: "yearly" | "monthly") {
    const params = new URLSearchParams(searchParams.toString());
    params.set("section", "income");
    params.set("view", next);
    params.set("year", String(year));
    if (next === "monthly") params.set("month", String(month));
    router.replace(`/financial-reports?${params.toString()}`);
  }

  return (
    <div
      className="row no-print"
      style={{ gap: "0.75rem", flexWrap: "wrap", alignItems: "end", justifyContent: "space-between" }}
    >
      <div className="financial-reports-nav" role="tablist" aria-label="Income statement view">
        <button
          type="button"
          role="tab"
          aria-selected={view === "yearly"}
          className={view === "yearly" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setView("yearly")}
        >
          Yearly
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "monthly"}
          className={view === "monthly" ? "settings-subtab active" : "settings-subtab"}
          onClick={() => setView("monthly")}
        >
          Monthly
        </button>
      </div>
      <div className="row" style={{ gap: "0.75rem", flexWrap: "wrap", alignItems: "end" }}>
        <IncomeStatementYearSelector year={year} years={years} />
        {view === "monthly" ? (
          <label className="field" style={{ maxWidth: 180, margin: 0, fontSize: "0.78rem" }}>
            Month
            <select
              value={month}
              onChange={(e) => {
                const params = new URLSearchParams(searchParams.toString());
                params.set("section", "income");
                params.set("view", "monthly");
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
        ) : null}
      </div>
    </div>
  );
}
