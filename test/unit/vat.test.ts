import { describe, expect, it } from 'vitest';
import { negateVatLines, sumVatLines, vatLinesOf } from '../../src/domain/vat.js';

describe('vatLinesOf', () => {
  it('puts an order without rates at 10%', () => {
    expect(vatLinesOf(1100, null)).toEqual([{ vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 }]);
  });

  it('splits each rate, lowest first, and the lines add up to the total', () => {
    const lines = vatLinesOf(1501, [
      { vat_rate_bp: 2100, total_cents: 400 },
      { vat_rate_bp: 1000, total_cents: 1101 },
    ]);
    expect(lines.map((line) => line.vat_rate_bp)).toEqual([1000, 2100]);
    expect(lines.reduce((sum, line) => sum + line.base_cents + line.vat_cents, 0)).toBe(1501);
  });
});

describe('sumVatLines', () => {
  it('adds up by rate, and an invoice and its corrective one cancel out', () => {
    const lines = vatLinesOf(1210, [{ vat_rate_bp: 2100, total_cents: 1210 }]);
    expect(sumVatLines([...lines, ...vatLinesOf(1100, null), ...lines])).toEqual([
      { vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 },
      { vat_rate_bp: 2100, base_cents: 2000, vat_cents: 420 },
    ]);
    expect(sumVatLines([...lines, ...negateVatLines(lines)])).toEqual([
      { vat_rate_bp: 2100, base_cents: 0, vat_cents: 0 },
    ]);
    expect(sumVatLines([])).toEqual([]);
  });
});
