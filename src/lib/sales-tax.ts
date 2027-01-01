export function salesTaxCents(
  company: { taxEnabled?: boolean | null; vatRate?: number | null },
  subtotalCents: number,
) {
  if (company.taxEnabled === false) return 0;
  const subtotal = Math.max(0, Math.round(subtotalCents || 0));
  const rate = Number(company.vatRate);
  const vatRate = Number.isFinite(rate) ? rate : 0.125;
  return Math.round(subtotal * vatRate);
}
