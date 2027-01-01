"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  closeAccountingPeriodAction,
  reopenAccountingPeriodAction,
} from "@/app/actions/financial-reports";

export function PeriodCloseForm({
  defaultPeriod,
  closedPeriods,
}: {
  defaultPeriod: string;
  closedPeriods: { periodKey: string }[];
}) {
  const [periodKey, setPeriodKey] = useState(defaultPeriod);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const router = useRouter();

  return (
    <div className="stack" style={{ gap: "0.85rem" }}>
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
          else {
            setMessage(`Closed ${periodKey}. New journals cannot post into this month.`);
            router.refresh();
          }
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
          {pending ? "Saving…" : "Close period"}
        </button>
      </form>

      {closedPeriods.length ? (
        <div className="stack" style={{ gap: "0.35rem" }}>
          <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
            Closed months — reopen to post or reverse dated in that month.
          </p>
          {closedPeriods.map((p) => (
            <form
              key={p.periodKey}
              className="row"
              style={{ gap: "0.5rem", alignItems: "center" }}
              onSubmit={async (e) => {
                e.preventDefault();
                setPending(true);
                setError(null);
                setMessage(null);
                const result = await reopenAccountingPeriodAction(p.periodKey);
                setPending(false);
                if ("error" in result && result.error) setError(result.error);
                else {
                  setMessage(`Reopened ${p.periodKey}.`);
                  router.refresh();
                }
              }}
            >
              <span style={{ fontSize: "0.88rem" }}>{p.periodKey}</span>
              <button type="submit" className="btn btn-secondary btn-sm" disabled={pending}>
                Reopen
              </button>
            </form>
          ))}
        </div>
      ) : null}

      {error ? (
        <p style={{ margin: 0, color: "var(--danger, #b91c1c)", fontSize: "0.85rem" }}>{error}</p>
      ) : null}
      {message ? <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>{message}</p> : null}
      <p className="muted" style={{ margin: 0, fontSize: "0.78rem" }}>
        Closing locks the month so expenses, sales, and payments dated in that period cannot be
        posted or reversed. Reopen if you need to correct that month.
      </p>
    </div>
  );
}
