import { describe, expect, it } from 'vitest';
import { aeatDate, businessDateOf, calendarDateOf } from '../../src/domain/dates.js';
import { safeErrorMeta } from '../../src/domain/error-meta.js';
import { euros, splitVat } from '../../src/domain/money.js';
import { qrUrl, recordHash } from '../../src/domain/record-hash.js';

describe('splitVat', () => {
  it.each([
    [1100, 1000, 100],
    [2750, 2500, 250],
    [1, 1, 0],
    [0, 0, 0],
    [1234, 1122, 112],
  ])('splits %i cents into base %i and VAT %i', (total, base, vat) => {
    expect(splitVat(total)).toEqual({ base_cents: base, vat_cents: vat });
  });

  it('keeps the sign and always adds up to the total', () => {
    expect(splitVat(-2750)).toEqual({ base_cents: -2500, vat_cents: -250 });
    for (const total of [3, 7, 99, 1001, 12_345, -333]) {
      const { base_cents, vat_cents } = splitVat(total);
      expect(base_cents + vat_cents).toBe(total);
    }
  });

  it('uses the given rate', () => {
    expect(splitVat(2100, 2100)).toEqual({ base_cents: 1736, vat_cents: 364 });
  });
});

describe('euros', () => {
  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [1234, '12.34'],
    [-50, '-0.50'],
    [-2750, '-27.50'],
  ])('writes %i cents as %s', (cents, text) => {
    expect(euros(cents)).toBe(text);
  });
});

describe('dates', () => {
  it('gives the business date in the Madrid time zone', () => {
    expect(businessDateOf(new Date('2026-12-20T22:59:00Z'))).toBe('2026-12-20');
    expect(businessDateOf(new Date('2026-12-21T00:59:00Z'))).toBe('2026-12-20');
    expect(businessDateOf(new Date('2026-12-21T01:00:00Z'))).toBe('2026-12-21');
    expect(businessDateOf(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31');
    expect(businessDateOf(new Date('2026-07-01T22:30:00Z'))).toBe('2026-07-01');
  });

  it('gives the calendar date in the Madrid time zone', () => {
    expect(calendarDateOf(new Date('2026-12-20T22:59:00Z'))).toBe('2026-12-20');
    expect(calendarDateOf(new Date('2026-12-20T23:30:00Z'))).toBe('2026-12-21');
  });

  it('writes the date the AEAT way', () => {
    expect(aeatDate('2026-12-20')).toBe('20-12-2026');
  });
});

describe('recordHash', () => {
  const base = {
    issuerNif: '99999999R',
    series: 'S',
    number: 1,
    date: '2026-12-20',
    type: 'F2' as const,
    vatCents: 250,
    totalCents: 2750,
    previousHash: null,
    generatedAt: '2026-12-20T10:00:00.000Z',
  };

  it('is 64 uppercase hex characters and the same for the same record', () => {
    expect(recordHash(base)).toMatch(/^[0-9A-F]{64}$/);
    expect(recordHash(base)).toBe(recordHash({ ...base }));
  });

  it.each([
    ['the number', { number: 2 }],
    ['the series', { series: 'F' }],
    ['the total', { totalCents: 2751 }],
    ['the VAT', { vatCents: 251 }],
    ['the type', { type: 'F1' as const }],
    ['the date', { date: '2026-12-21' }],
    ['the previous hash', { previousHash: 'A'.repeat(64) }],
    ['the moment', { generatedAt: '2026-12-20T10:00:01.000Z' }],
    ['the issuer', { issuerNif: '12345678Z' }],
  ])('changes when %s changes', (_name, change) => {
    expect(recordHash({ ...base, ...change })).not.toBe(recordHash(base));
  });
});

describe('qrUrl', () => {
  it('builds the validation address', () => {
    expect(qrUrl('https://aeat.test/qr', '99999999R', 'R', 3, '2026-12-20', -550)).toBe(
      'https://aeat.test/qr?nif=99999999R&numserie=R-3&fecha=20-12-2026&importe=-5.50',
    );
  });
});

describe('safeErrorMeta', () => {
  it('keeps only the name and the string code', () => {
    expect(safeErrorMeta(Object.assign(new Error('secret'), { code: 'ECONNRESET' }))).toEqual({
      errorName: 'Error',
      errorCode: 'ECONNRESET',
    });
    expect(safeErrorMeta(new TypeError('x'))).toEqual({ errorName: 'TypeError' });
    expect(safeErrorMeta('text')).toEqual({ errorName: 'UnknownError' });
  });
});
