export const VAT_RATE_BP = 1000;

/** Splits a VAT-included total in cents into the taxable base and the VAT, keeping the sign of the total. */
export function splitVat(totalCents: number, rateBp = VAT_RATE_BP): { base_cents: number; vat_cents: number } {
  const sign = totalCents < 0 ? -1 : 1;
  const total = Math.abs(totalCents);
  const base = Math.round((total * 10_000) / (10_000 + rateBp));
  return { base_cents: sign * base, vat_cents: sign * (total - base) };
}

/** Writes cents as the AEAT amount, for example 1234 as "12.34" and -50 as "-0.50". */
export function euros(cents: number): string {
  const abs = Math.abs(cents);
  const text = `${String(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}
