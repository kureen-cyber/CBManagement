"use client";

import { useState } from "react";
import { closeAccountingPeriodAction } from "@/app/actions/financial-reports";

export function PeriodCloseForm({ defaultPeriod }: { defaultPeriod: string }) {
  const [periodKey, setPeriodKey] = useState(defaultPeriod);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <form
      className="stack"
      style={{ gap: "0.5rem", maxWidth: 360 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        setMessage(null);
        const result = await closeAccountingPeriodAction(periodKey);
        setPending(false);
        if ("error" in result && result.error) setError(result.error);
        else setMessage(`Closed ${periodKey}. New journals cannot post into this month.`);
      }}
    >
      <label className="field" style={{ margin: 0 }}>
        Close period
        <input
          type="month"
          value={periodKey}
          onChange={(e) => setPeriodKey(e.target.value)}
          required
        />
      </label>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Closing…" : "Close period"}
      </button>
      {error ? (
        <p style={{ margin: 0, color: "var(--danger, #b91c1c)", fontSize: "0.85rem" }}>{error}</p>
      ) : null}
      {message ? <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>{message}</p> : null}
      <p className="muted" style={{ margin: 0, fontSize: "0.78rem" }}>
        Closing locks the month so expenses, sales, and payments dated in that period cannot be
        posted or reversed.
      </p>
    </form>
  );
}
