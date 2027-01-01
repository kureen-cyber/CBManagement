export const NAV_ITEMS = [
  { href: "/home", label: "Dashboard" },
  { href: "/pos", label: "POS" },
  { href: "/inventory", label: "Inventory" },
  { href: "/customers", label: "Customers" },
  { href: "/suppliers", label: "Suppliers" },
  { href: "/quotations", label: "Quotations" },
  { href: "/jobs", label: "Jobs" },
  { href: "/invoices", label: "Invoices" },
  { href: "/payments", label: "Payments" },
  { href: "/receivables", label: "Receivables" },
  { href: "/payables", label: "Payables" },
  { href: "/employees", label: "Employees" },
  { href: "/reports", label: "Reports" },
  { href: "/marketing", label: "Marketing" },
  { href: "/analytics", label: "Analytics" },
  { href: "/financial-reports", label: "Financial Reports" },
  { href: "/settings", label: "Settings" },
  { href: "/ai-assistant", label: "AI Assistant" },
] as const;

/** Units shown as a dropdown on Inventory and Supplier item forms. */
export const ITEM_UNITS = ["each", "lb", "kg"] as const;

export type ItemUnit = (typeof ITEM_UNITS)[number];

export function unitSelectOptions(current?: string | null): string[] {
  const value = String(current || "").trim();
  if (value && !(ITEM_UNITS as readonly string[]).includes(value)) {
    return [value, ...ITEM_UNITS];
  }
  return [...ITEM_UNITS];
}

/** Common units for supplier procurement lines and inventory. */
export const SUPPLY_UNITS = [
  "each",
  "lb",
  "kg",
  "g",
  "case",
  "dozen",
  "pack",
  "box",
  "m",
  "L",
  "bag",
] as const;

/** Supply database item classification for quotations and expenses. */
export const SUPPLY_TYPES = [
  { value: "MATERIAL", label: "Material" },
  { value: "EQUIPMENT", label: "Equipment" },
  { value: "EQUIPMENT_RENTAL", label: "Equipment rental" },
  { value: "STOCK_ITEM", label: "Stock item" },
] as const;

export type SupplyType = (typeof SUPPLY_TYPES)[number]["value"];

export function supplyTypeLabel(type: string): string {
  const known = SUPPLY_TYPES.find((t) => t.value === type)?.label;
  if (known) return known;
  const raw = String(type || "").trim();
  if (!raw) return "Other";
  return raw
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Built-in supply type values (custom categories are free-text). */
export function isBuiltInSupplyType(type: string): boolean {
  return SUPPLY_TYPES.some((t) => t.value === type);
}

/** Methods for expenses and outgoing Payments (salary, supplier, operational). */
export const OUTGOING_PAYMENT_METHODS: { value: string; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "BANK", label: "Bank transfer" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "CARD", label: "Card" },
];

/** Suggestion chips only — users can type any expense category. */
export const EXPENSE_CATEGORIES = [
  "Materials",
  "Transport",
  "Equipment",
  "Equipment rental",
  "Utilities",
  "Rent",
  "Fuel",
  "Subcontractor",
  "Office",
  "Stock",
  "Subscription",
  "Bank charges",
  "Loan Principal Payment",
  "Loan Interest",
  "VAT payment",
  "Capital Purchase",
  "Reserve and/or Escrow",
  "Owner's Withdrawal",
  "Other",
] as const;

/** Suggestion chips only — users can type any product/service category name. */
export const PRODUCT_CATEGORIES = [
  "General",
  "Grocery",
  "Personal hygiene",
  "Gift items",
  "Retail",
  "Food & drink",
  "Electronics",
  "Clothing",
  "Hardware",
  "Beauty",
  "Service — labour",
  "Service — repair",
  "Service — consult",
  "Service — fixed price",
  "Other",
] as const;

export function isSupabaseConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return Boolean(
    url &&
      key &&
      !url.includes("YOUR_PROJECT") &&
      key !== "YOUR_ANON_KEY" &&
      url.length > 10 &&
      key.length > 10,
  );
}

/** Demo browsing is off in production builds, even if an env var is set by mistake. */
export function isDemoModeEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") return true;
  return false;
}
