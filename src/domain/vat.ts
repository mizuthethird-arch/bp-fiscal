import { splitVat, VAT_RATE_BP } from './money.js';

/** Part of an order total that has one VAT rate, VAT included. */
export interface RateTotal {
  vat_rate_bp: number;
  total_cents: number;
}

export interface VatLine {
  vat_rate_bp: number;
  base_cents: number;
  vat_cents: number;
}

/** Splits an order total into base and VAT for each rate, lowest rate first. An order without rates is all at 10%. */
export function vatLinesOf(totalCents: number, rates: RateTotal[] | null): VatLine[] {
  const totals = rates ?? [{ vat_rate_bp: VAT_RATE_BP, total_cents: totalCents }];
  return totals
    .map(({ vat_rate_bp, total_cents }) => ({ vat_rate_bp, ...splitVat(total_cents, vat_rate_bp) }))
    .sort((a, b) => a.vat_rate_bp - b.vat_rate_bp);
}

/** Adds up the lines of many invoices by VAT rate, lowest rate first. */
export function sumVatLines(lines: VatLine[]): VatLine[] {
  const sums = new Map<number, VatLine>();
  for (const line of lines) {
    const sum = sums.get(line.vat_rate_bp) ?? { vat_rate_bp: line.vat_rate_bp, base_cents: 0, vat_cents: 0 };
    sum.base_cents += line.base_cents;
    sum.vat_cents += line.vat_cents;
    sums.set(line.vat_rate_bp, sum);
  }
  return [...sums.values()].sort((a, b) => a.vat_rate_bp - b.vat_rate_bp);
}

/** The lines of the corrective invoice that cancels an invoice. */
export function negateVatLines(lines: VatLine[]): VatLine[] {
  return lines.map((line) => ({ ...line, base_cents: -line.base_cents, vat_cents: -line.vat_cents }));
}
