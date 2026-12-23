import type { ExportInvoice } from './reports.js';

export interface ExportFile {
  body: Buffer;
  contentType: string;
  extension: string;
}

const COLUMNS = [
  'fecha',
  'numero',
  'tipo',
  'rectifica_a',
  'cliente',
  'nif',
  'base_10',
  'iva_10',
  'base_21',
  'iva_21',
  'total',
];

const decimal = (cents: number): string => (cents / 100).toFixed(2).replace('.', ',');

/** Quotes a text cell. A leading = + - @ gets an apostrophe, so a spreadsheet never runs it as a formula. */
function textCell(value: string | null): string {
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csvRow(invoice: ExportInvoice): string {
  const amounts = [1000, 2100].flatMap((rate) => {
    const line = invoice.vat_lines.find((item) => item.vat_rate_bp === rate);
    return [line?.base_cents ?? 0, line?.vat_cents ?? 0];
  });
  return [
    invoice.date,
    invoice.number,
    invoice.kind,
    textCell(invoice.rectifies),
    textCell(invoice.customer_name),
    textCell(invoice.customer_nif),
    ...[...amounts, invoice.total_cents].map(decimal),
  ].join(';');
}

/** One row for each invoice, ready for a Spanish spreadsheet: semicolons, decimal commas and a UTF-8 mark. */
export function csvFile(invoices: ExportInvoice[]): ExportFile {
  const text = [COLUMNS.join(';'), ...invoices.map(csvRow)].map((line) => `${line}\r\n`).join('');
  return { body: Buffer.from(`\uFEFF${text}`, 'utf8'), contentType: 'text/csv; charset=utf-8', extension: 'csv' };
}

const RECORD_LENGTH = 254;
const CUSTOMER_ACCOUNT = '430000000000';
const SALES_ACCOUNT = '700000000000';

const amount = (cents: number): string =>
  `${cents < 0 ? '-' : '+'}${(Math.abs(cents) / 100).toFixed(2).padStart(13, '0')}`;
const percent = (rateBp: number): string => (rateBp / 100).toFixed(2).padStart(5, '0');

/** Writes each value at its position (the first is 1) in a line of spaces that ends in E (euros) and N. */
function a3Record(fields: [position: number, length: number, value: string][]): string {
  const line = Array<string>(RECORD_LENGTH).fill(' ');
  for (const [position, length, value] of [...fields, [253, 1, 'E'], [254, 1, 'N']] as typeof fields) {
    const text = value.replace(/[\r\n\t]/g, ' ').slice(0, length);
    line.splice(position - 1, text.length, ...text.split(''));
  }
  return `${line.join('')}\r\n`;
}

function a3Records(companyCode: string, invoice: ExportInvoice): string[] {
  const date = invoice.date.replace(/-/g, '');
  const concept = `Factura ${invoice.number}`;
  const start = (type: string): [number, number, string][] => [
    [1, 1, '4'],
    [2, 5, companyCode],
    [7, 8, date],
    [15, 1, type],
    [59, 10, invoice.number],
    [70, 30, concept],
  ];
  const header = a3Record([
    ...start(invoice.kind === 'rectifying' ? '2' : '1'),
    [16, 12, CUSTOMER_ACCOUNT],
    [28, 30, invoice.customer_name ?? 'Clientes varios'],
    [58, 1, '1'],
    [69, 1, 'I'],
    [100, 14, amount(invoice.total_cents)],
    [176, 14, invoice.customer_nif ?? ''],
    [190, 40, invoice.customer_name ?? ''],
    [237, 8, date],
    [245, 8, date],
  ]);
  const details = invoice.vat_lines.map((line, index) =>
    a3Record([
      ...start('9'),
      [16, 12, SALES_ACCOUNT],
      [28, 30, 'Ventas'],
      [58, 1, 'C'],
      [69, 1, index === invoice.vat_lines.length - 1 ? 'U' : 'M'],
      [100, 2, '01'],
      [102, 14, amount(line.base_cents)],
      [116, 5, percent(line.vat_rate_bp)],
      [121, 14, amount(line.vat_cents)],
      [173, 2, '01'],
      [175, 1, 'S'],
    ]),
  );
  return [header, ...details];
}

/** The fixed-width SUENLACE.DAT file of A3: a header for each invoice and one detail for each VAT rate. */
export function a3File(companyCode: string, invoices: ExportInvoice[]): ExportFile {
  const text = invoices.flatMap((invoice) => a3Records(companyCode, invoice)).join('');
  return { body: Buffer.from(text, 'latin1'), contentType: 'application/octet-stream', extension: 'dat' };
}
