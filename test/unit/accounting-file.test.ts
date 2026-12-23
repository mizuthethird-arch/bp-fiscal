import { describe, expect, it, vi } from 'vitest';
import { createFileAccountingExporter } from '../../src/adapters/accounting-file.js';
import type { ExportInvoice } from '../../src/domain/reports.js';

const ticket: ExportInvoice = {
  number: 'S-1',
  date: '2026-12-05',
  kind: 'simplified',
  rectifies: null,
  base_cents: 2000,
  vat_cents: 310,
  total_cents: 2310,
  vat_lines: [
    { vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 },
    { vat_rate_bp: 2100, base_cents: 1000, vat_cents: 210 },
  ],
  customer_name: null,
  customer_nif: null,
};
const corrective: ExportInvoice = {
  number: 'R-1',
  date: '2026-12-06',
  kind: 'rectifying',
  rectifies: 'F-1',
  base_cents: -1000,
  vat_cents: -100,
  total_cents: -1100,
  vat_lines: [{ vat_rate_bp: 1000, base_cents: -1000, vat_cents: -100 }],
  customer_name: 'Peña "O Mar"; SL',
  customer_nif: 'B15000001',
};

async function write(target: 'csv' | 'a3' | 'holded', invoices: ExportInvoice[]) {
  const put = vi.fn<(key: string, body: Buffer, contentType: string, fileName: string) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const exporter = createFileAccountingExporter({ store: { put }, a3CompanyCode: '00042' });
  const key = await exporter.export({ id: 'e1', target, from: '2026-12-01', to: '2026-12-31', invoices });
  const [writtenKey, body, contentType, fileName] = put.mock.calls[0] ?? ['', Buffer.alloc(0), '', ''];
  expect(writtenKey).toBe(key);
  return { key, body, contentType, fileName };
}

describe('the CSV file', () => {
  it('has a header and one row for each invoice, with the VAT by rate and decimal commas', async () => {
    const { key, body, contentType, fileName } = await write('csv', [ticket, corrective]);
    expect(fileName).toBe('facturas-csv-2026-12-01-2026-12-31.csv');
    expect(key).toBe('accounting/e1.csv');
    expect(contentType).toBe('text/csv; charset=utf-8');
    expect(body.toString('utf8')).toBe(
      [
        '\uFEFFfecha;numero;tipo;rectifica_a;cliente;nif;base_10;iva_10;base_21;iva_21;total',
        '2026-12-05;S-1;simplified;;;;10,00;1,00;10,00;2,10;23,10',
        '2026-12-06;R-1;rectifying;F-1;"Peña ""O Mar""; SL";B15000001;-10,00;-1,00;0,00;0,00;-11,00',
        '',
      ].join('\r\n'),
    );
  });

  it.each(['=1+1', '+1', '-1', '@x'])('never lets the name %s run as a formula', async (name) => {
    const { body } = await write('csv', [{ ...ticket, customer_name: name }]);
    expect(body.toString('utf8')).toContain(`;'${name};`);
  });

  it('is only the header for a period without invoices, and is what the other targets get', async () => {
    const { key, body } = await write('holded', []);
    expect(key).toBe('accounting/e1.csv');
    expect(body.toString('utf8').trim().split('\r\n')).toHaveLength(1);
  });
});

describe('the A3 file', () => {
  const at = (line: string, position: number, length: number) => line.slice(position - 1, position - 1 + length);

  it('has a header for each invoice and a detail for each rate, in lines of 256 bytes', async () => {
    const { key, body } = await write('a3', [ticket, corrective]);
    expect(key).toBe('accounting/e1.dat');
    expect(body.length).toBe(5 * 256);
    const lines = body.toString('latin1').split('\r\n').slice(0, -1);
    expect(lines.map((line) => at(line, 15, 1))).toEqual(['1', '9', '9', '2', '9']);
    expect(lines.map((line) => at(line, 69, 1))).toEqual(['I', 'M', 'U', 'I', 'U']);
    expect(lines.every((line) => at(line, 1, 6) === '400042' && line.endsWith('EN'))).toBe(true);
    const [header = '', , detail21 = '', negative = ''] = lines;
    expect(at(header, 7, 8)).toBe('20261205');
    expect(at(header, 28, 16)).toBe('Clientes varios ');
    expect(at(header, 59, 10)).toBe('S-1       ');
    expect(at(header, 100, 14)).toBe('+0000000023.10');
    expect(at(detail21, 102, 14)).toBe('+0000000010.00');
    expect(at(detail21, 116, 5)).toBe('21.00');
    expect(at(detail21, 121, 14)).toBe('+0000000002.10');
    expect(at(negative, 100, 14)).toBe('-0000000011.00');
    expect(at(negative, 176, 9)).toBe('B15000001');
    expect(at(negative, 190, 16)).toBe('Peña "O Mar"; SL');
  });

  it('never lets a line break in a name split a record', async () => {
    const { body } = await write('a3', [{ ...corrective, customer_name: 'A\r\nB' }]);
    expect(body.length).toBe(2 * 256);
    expect(body.toString('latin1').split('\r\n')).toHaveLength(3);
  });
});
