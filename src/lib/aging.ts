export type AgeBucketId = "current" | "d1_30" | "d31_60" | "d61_90" | "d90";

export const AGE_BUCKETS: { id: AgeBucketId; label: string }[] = [
  { id: "current", label: "Current" },
  { id: "d1_30", label: "1–30 days" },
  { id: "d31_60", label: "31–60 days" },
  { id: "d61_90", label: "61–90 days" },
  { id: "d90", label: "90+ days" },
];

export function ageBucket(dueDate: Date, asOf: Date = new Date()): AgeBucketId {
  const days = Math.floor((asOf.getTime() - dueDate.getTime()) / 86400000);
  if (days <= 0) return "current";
  if (days <= 30) return "d1_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90";
}

export type AgedRow = {
  id: string;
  label: string;
  reference: string;
  amount: number;
  dueDate: Date;
  bucket: AgeBucketId;
};

export function emptyAgeTotals(): Record<AgeBucketId, number> {
  return { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
}

export function addToAgeTotals(
  totals: Record<AgeBucketId, number>,
  row: { amount: number; dueDate: Date },
  asOf: Date = new Date(),
) {
  const bucket = ageBucket(row.dueDate, asOf);
  totals[bucket] += row.amount;
  return bucket;
}
