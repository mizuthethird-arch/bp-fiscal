import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AccountingExport, AccountingTarget, ExportInvoice, Window, ZReport } from '../domain/reports.js';
import { sumVatLines, type VatLine } from '../domain/vat.js';

function condition(window: Window, timeColumn: string): { sql: string; args: unknown[] } {
  if (window.kind === 'date') return { sql: 'business_date = ?', args: [window.date] };
  if (window.after === null) return { sql: `${timeColumn} <= ?`, args: [window.upTo] };
  return { sql: `${timeColumn} > ? AND ${timeColumn} <= ?`, args: [window.after, window.upTo] };
}

export interface Totals {
  invoice_count: number;
  first_number: number | null;
  last_number: number | null;
  base_cents: number;
  vat_cents: number;
  total_cents: number;
  cash_cents: number;
  card_cents: number;
  refunds_cents: number;
  vat_lines: VatLine[];
}

/** Adds up the invoices, the payments and the refunds of a window. Rectifying invoices count with their negative amounts. */
export async function totalsOf(tx: PoolConnection, window: Window): Promise<Totals> {
  const invoices = condition(window, 'issued_at');
  const [invoiceRows] = await tx.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(base_cents), 0) AS base, COALESCE(SUM(vat_cents), 0) AS vat,
       COALESCE(SUM(total_cents), 0) AS total, MIN(CASE WHEN series = 'S' THEN number END) AS first,
       MAX(CASE WHEN series = 'S' THEN number END) AS last FROM invoices WHERE ${invoices.sql}`,
    invoices.args,
  );
  const [lineRows] = await tx.query<RowDataPacket[]>(
    `SELECT vat_lines FROM invoices WHERE ${invoices.sql}`,
    invoices.args,
  );
  const payments = condition(window, 'paid_at');
  const [paymentRows] = await tx.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(CASE WHEN method = 'cash' THEN amount_cents END), 0) AS cash,
       COALESCE(SUM(CASE WHEN method LIKE 'card%' THEN amount_cents END), 0) AS card
     FROM fiscal_payments WHERE ${payments.sql}`,
    payments.args,
  );
  const refunds = condition(window, 'refunded_at');
  const [refundRows] = await tx.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS refunded FROM fiscal_refunds WHERE ${refunds.sql}`,
    refunds.args,
  );
  const sums = invoiceRows[0] as RowDataPacket;
  return {
    invoice_count: Number(sums['count']),
    first_number: sums['first'] === null ? null : Number(sums['first']),
    last_number: sums['last'] === null ? null : Number(sums['last']),
    base_cents: Number(sums['base']),
    vat_cents: Number(sums['vat']),
    total_cents: Number(sums['total']),
    cash_cents: Number((paymentRows[0] as RowDataPacket)['cash']),
    card_cents: Number((paymentRows[0] as RowDataPacket)['card']),
    refunds_cents: Number((refundRows[0] as RowDataPacket)['refunded']),
    vat_lines: sumVatLines(lineRows.flatMap((row) => row['vat_lines'] as VatLine[])),
  };
}

/** The business date a shift belongs to: that of its first payment, or null when it took none. */
export async function firstPaymentDate(tx: PoolConnection, window: Window): Promise<string | null> {
  const payments = condition(window, 'paid_at');
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(MIN(business_date), '%Y-%m-%d') AS date FROM fiscal_payments WHERE ${payments.sql}`,
    payments.args,
  );
  return (rows[0] as RowDataPacket)['date'] as string | null;
}

export interface NewZReport extends Totals {
  id: string;
  scope: 'shift' | 'day';
  periodKey: string;
  shiftId: string | null;
  businessDate: string;
  generatedAt: Date;
}

export async function insertZReport(tx: PoolConnection, report: NewZReport): Promise<void> {
  await tx.query(
    `INSERT INTO z_reports (id, scope, period_key, shift_id, business_date, generated_at, invoice_count, first_number,
       last_number, base_cents, vat_cents, total_cents, cash_cents, card_cents, refunds_cents, vat_lines)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      report.id,
      report.scope,
      report.periodKey,
      report.shiftId,
      report.businessDate,
      report.generatedAt,
      report.invoice_count,
      report.first_number,
      report.last_number,
      report.base_cents,
      report.vat_cents,
      report.total_cents,
      report.cash_cents,
      report.card_cents,
      report.refunds_cents,
      JSON.stringify(report.vat_lines),
    ],
  );
}

function toZReport(row: RowDataPacket): ZReport {
  return {
    id: String(row['id']),
    scope: row['scope'] as 'shift' | 'day',
    shift_id: row['shift_id'] === null ? null : String(row['shift_id']),
    business_date: String(row['business_date']),
    generated_at: (row['generated_at'] as Date).toISOString(),
    invoice_count: Number(row['invoice_count']),
    first_number: row['first_number'] === null ? null : Number(row['first_number']),
    last_number: row['last_number'] === null ? null : Number(row['last_number']),
    base_cents: Number(row['base_cents']),
    vat_cents: Number(row['vat_cents']),
    total_cents: Number(row['total_cents']),
    cash_cents: Number(row['cash_cents']),
    card_cents: Number(row['card_cents']),
    refunds_cents: Number(row['refunds_cents']),
    vat_lines: row['vat_lines'] as ZReport['vat_lines'],
  };
}

const Z_SELECT = `SELECT id, scope, shift_id, DATE_FORMAT(business_date, '%Y-%m-%d') AS business_date, generated_at, invoice_count,
  first_number, last_number, base_cents, vat_cents, total_cents, cash_cents, card_cents, refunds_cents, vat_lines FROM z_reports`;

export async function readZReport(
  tx: PoolConnection,
  scope: 'shift' | 'day',
  periodKey: string,
): Promise<ZReport | null> {
  const [rows] = await tx.query<RowDataPacket[]>(`${Z_SELECT} WHERE scope = ? AND period_key = ?`, [scope, periodKey]);
  return rows[0] === undefined ? null : toZReport(rows[0]);
}

/** The invoices of the period, in the order they were issued, as the accounting systems get them. */
export async function invoicesForExport(tx: PoolConnection, from: string, to: string): Promise<ExportInvoice[]> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT CONCAT(i.series, '-', i.number) AS number, DATE_FORMAT(i.issued_on, '%Y-%m-%d') AS date, i.kind,
       CASE WHEN o.id IS NULL THEN NULL ELSE CONCAT(o.series, '-', o.number) END AS rectifies,
       i.base_cents, i.vat_cents, i.total_cents, i.vat_lines, i.customer_name, i.customer_nif
     FROM invoices i LEFT JOIN invoices o ON o.id = i.rectifies_id
     WHERE i.issued_on BETWEEN ? AND ? ORDER BY i.seq`,
    [from, to],
  );
  return rows.map((row) => ({
    number: String(row['number']),
    date: String(row['date']),
    kind: String(row['kind']),
    rectifies: row['rectifies'] === null ? null : String(row['rectifies']),
    base_cents: Number(row['base_cents']),
    vat_cents: Number(row['vat_cents']),
    total_cents: Number(row['total_cents']),
    vat_lines: row['vat_lines'] as VatLine[],
    customer_name: row['customer_name'] === null ? null : String(row['customer_name']),
    customer_nif: row['customer_nif'] === null ? null : String(row['customer_nif']),
  }));
}

const EXPORT_SELECT = `SELECT id, target, DATE_FORMAT(from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(to_date, '%Y-%m-%d') AS to_date,
  status, invoice_count, total_cents, file_key, created_at FROM accounting_exports`;

function toExport(row: RowDataPacket): AccountingExport {
  return {
    id: String(row['id']),
    target: row['target'] as AccountingTarget,
    from: String(row['from_date']),
    to: String(row['to_date']),
    status: row['status'] as 'sent' | 'failed',
    invoice_count: Number(row['invoice_count']),
    total_cents: Number(row['total_cents']),
    file_key: row['file_key'] === null ? null : String(row['file_key']),
    created_at: (row['created_at'] as Date).toISOString(),
  };
}

/** The export of a target and period, with its row locked until the transaction ends. */
export async function lockExport(
  tx: PoolConnection,
  target: AccountingTarget,
  from: string,
  to: string,
): Promise<AccountingExport | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `${EXPORT_SELECT} WHERE target = ? AND from_date = ? AND to_date = ? FOR UPDATE`,
    [target, from, to],
  );
  return rows[0] === undefined ? null : toExport(rows[0]);
}

export async function saveExport(
  tx: PoolConnection,
  exportRow: {
    id: string;
    target: AccountingTarget;
    from: string;
    to: string;
    status: 'sent' | 'failed';
    invoiceCount: number;
    totalCents: number;
    fileKey: string | null;
    createdAt: Date;
    error: string | null;
  },
): Promise<AccountingExport> {
  await tx.query(
    `INSERT INTO accounting_exports (id, target, from_date, to_date, status, invoice_count, total_cents, file_key, created_at, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), invoice_count = VALUES(invoice_count),
       total_cents = VALUES(total_cents), file_key = VALUES(file_key), created_at = VALUES(created_at), error = VALUES(error)`,
    [
      exportRow.id,
      exportRow.target,
      exportRow.from,
      exportRow.to,
      exportRow.status,
      exportRow.invoiceCount,
      exportRow.totalCents,
      exportRow.fileKey,
      exportRow.createdAt,
      exportRow.error,
    ],
  );
  return (await lockExport(tx, exportRow.target, exportRow.from, exportRow.to)) as AccountingExport;
}
