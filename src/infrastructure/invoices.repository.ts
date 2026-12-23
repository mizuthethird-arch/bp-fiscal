import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AeatStatus, Invoice, InvoiceKind, VeriFactuRecord } from '../domain/invoice.js';
import type { VatLine } from '../domain/vat.js';

const SELECT = `SELECT i.id, i.seq, i.order_id, i.series, i.number, i.kind, i.rectifies_id, i.issued_at, i.base_cents,
  i.vat_cents, i.total_cents, i.vat_lines, i.customer_name, i.customer_nif, r.hash, r.previous_hash, r.qr_url,
  s.aeat_status
  FROM invoices i JOIN verifactu_records r ON r.invoice_id = i.id JOIN verifactu_submissions s ON s.record_id = r.id`;

function toInvoice(row: RowDataPacket): Invoice {
  return {
    id: String(row['id']),
    order_id: String(row['order_id']),
    series: String(row['series']),
    number: Number(row['number']),
    kind: row['kind'] as InvoiceKind,
    rectifies_id: row['rectifies_id'] === null ? null : String(row['rectifies_id']),
    issued_at: (row['issued_at'] as Date).toISOString(),
    base_cents: Number(row['base_cents']),
    vat_cents: Number(row['vat_cents']),
    total_cents: Number(row['total_cents']),
    vat_lines: row['vat_lines'] as VatLine[],
    hash: String(row['hash']),
    previous_hash: row['previous_hash'] === null ? null : String(row['previous_hash']),
    qr_url: String(row['qr_url']),
    aeat_status: row['aeat_status'] as AeatStatus,
    customer:
      row['customer_name'] === null ? null : { name: String(row['customer_name']), nif: String(row['customer_nif']) },
  };
}

/** Takes the next number of a series and keeps the counter locked until the transaction ends. */
export async function nextNumber(tx: PoolConnection, series: string): Promise<number> {
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT last_number FROM invoice_counters WHERE series = ? FOR UPDATE',
    [series],
  );
  const number = Number(rows[0]?.['last_number']) + 1;
  await tx.query('UPDATE invoice_counters SET last_number = ? WHERE series = ?', [number, series]);
  return number;
}

/** The hash of the last record of the chain, with the chain locked until the transaction ends. */
export async function lockChain(tx: PoolConnection): Promise<string | null> {
  const [rows] = await tx.query<RowDataPacket[]>('SELECT last_hash FROM record_chain WHERE id = 1 FOR UPDATE');
  const last = rows[0]?.['last_hash'];
  return last === null || last === undefined ? null : String(last);
}

export async function setChainHash(tx: PoolConnection, hash: string): Promise<void> {
  await tx.query('UPDATE record_chain SET last_hash = ? WHERE id = 1', [hash]);
}

export interface NewInvoice {
  id: string;
  orderId: string;
  series: string;
  number: number;
  kind: InvoiceKind;
  rectifiesId: string | null;
  issuedAt: Date;
  issuedOn: string;
  businessDate: string;
  baseCents: number;
  vatCents: number;
  totalCents: number;
  vatLines: VatLine[];
  customer: { name: string; nif: string } | null;
  reason: string | null;
}

export async function insertInvoice(tx: PoolConnection, invoice: NewInvoice): Promise<void> {
  await tx.query(
    `INSERT INTO invoices (id, order_id, series, number, kind, rectifies_id, issued_at, issued_on, business_date,
       base_cents, vat_cents, total_cents, vat_lines, customer_name, customer_nif, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      invoice.id,
      invoice.orderId,
      invoice.series,
      invoice.number,
      invoice.kind,
      invoice.rectifiesId,
      invoice.issuedAt,
      invoice.issuedOn,
      invoice.businessDate,
      invoice.baseCents,
      invoice.vatCents,
      invoice.totalCents,
      JSON.stringify(invoice.vatLines),
      invoice.customer?.name ?? null,
      invoice.customer?.nif ?? null,
      invoice.reason,
    ],
  );
}

export async function insertRecord(
  tx: PoolConnection,
  record: { id: string; invoiceId: string; hash: string; previousHash: string | null; qrUrl: string; createdAt: Date },
): Promise<void> {
  await tx.query(
    'INSERT INTO verifactu_records (id, invoice_id, hash, previous_hash, qr_url, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [record.id, record.invoiceId, record.hash, record.previousHash, record.qrUrl, record.createdAt],
  );
  await tx.query('INSERT INTO verifactu_submissions (record_id) VALUES (?)', [record.id]);
}

/** Finds an invoice by id and locks its row until the transaction ends. */
export async function lockInvoice(tx: PoolConnection, id: string): Promise<Invoice | null> {
  await tx.query('SELECT id FROM invoices WHERE id = ? FOR UPDATE', [id]);
  return readInvoice(tx, id);
}

export async function readInvoice(tx: PoolConnection, id: string): Promise<Invoice | null> {
  const [rows] = await tx.query<RowDataPacket[]>(`${SELECT} WHERE i.id = ?`, [id]);
  const row = rows[0];
  return row === undefined ? null : toInvoice(row);
}

/** The invoice that was issued for an order (a simplified or full one), if any. */
export async function readOrderInvoice(tx: PoolConnection, orderId: string): Promise<Invoice | null> {
  const [rows] = await tx.query<RowDataPacket[]>(`${SELECT} WHERE i.order_id = ? AND i.kind <> 'rectifying' LIMIT 1`, [
    orderId,
  ]);
  const row = rows[0];
  return row === undefined ? null : toInvoice(row);
}

/** The corrective invoice of an invoice, if one was issued. */
export async function readRectification(tx: PoolConnection, id: string): Promise<Invoice | null> {
  const [rows] = await tx.query<RowDataPacket[]>(`${SELECT} WHERE i.rectifies_id = ?`, [id]);
  const row = rows[0];
  return row === undefined ? null : toInvoice(row);
}

export interface InvoicePageQuery {
  before: number | null;
  limit: number;
  from: string | null;
  to: string | null;
}

/** One page of the invoice book, newest first, with one extra row to tell whether there is a next page. */
export async function listInvoices(
  conn: Pick<PoolConnection, 'query'>,
  query: InvoicePageQuery,
): Promise<{ items: Invoice[]; next_cursor: string | null }> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `${SELECT} WHERE (? IS NULL OR i.seq < ?) AND (? IS NULL OR i.business_date >= ?) AND (? IS NULL OR i.business_date <= ?)
     ORDER BY i.seq DESC LIMIT ?`,
    [query.before, query.before, query.from, query.from, query.to, query.to, query.limit + 1],
  );
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toInvoice),
    next_cursor: rows.length > query.limit && last !== undefined ? String(last['seq']) : null,
  };
}

export async function readRecord(
  conn: Pick<PoolConnection, 'query'>,
  invoiceId: string,
): Promise<VeriFactuRecord | null> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT r.id, r.invoice_id, r.kind, r.hash, r.previous_hash, s.aeat_status, s.submitted_at, s.aeat_message
     FROM verifactu_records r JOIN verifactu_submissions s ON s.record_id = r.id WHERE r.invoice_id = ?`,
    [invoiceId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  const submitted = row['submitted_at'] as Date | null;
  return {
    id: String(row['id']),
    invoice_id: String(row['invoice_id']),
    kind: row['kind'] as 'alta' | 'anulacion',
    hash: String(row['hash']),
    previous_hash: row['previous_hash'] === null ? null : String(row['previous_hash']),
    aeat_status: row['aeat_status'] as AeatStatus,
    submitted_at: submitted === null ? null : submitted.toISOString(),
    aeat_message: row['aeat_message'] === null ? null : String(row['aeat_message']),
  };
}

export interface ChainRow {
  series: string;
  number: number;
  kind: InvoiceKind;
  issued_on: string;
  vat_cents: number;
  total_cents: number;
  hash: string | null;
  previous_hash: string | null;
  created_at: Date | null;
}

/** Every invoice with its record, oldest first. The record fields are null when the record is gone. */
export async function readChain(conn: Pick<PoolConnection, 'query'>): Promise<ChainRow[]> {
  const [rows] = await conn.query<(ChainRow & RowDataPacket)[]>(
    `SELECT i.series, i.number, i.kind, DATE_FORMAT(i.issued_on, '%Y-%m-%d') AS issued_on, i.vat_cents, i.total_cents,
       r.hash, r.previous_hash, r.created_at
     FROM invoices i LEFT JOIN verifactu_records r ON r.invoice_id = i.id ORDER BY i.seq`,
  );
  return rows;
}
