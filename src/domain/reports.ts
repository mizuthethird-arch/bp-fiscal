import type { VatLine } from './vat.js';

export const ACCOUNTING_TARGETS = ['csv', 'holded', 'a3', 'quickbooks'] as const;
export type AccountingTarget = (typeof ACCOUNTING_TARGETS)[number];

export interface ZReport {
  id: string;
  scope: 'shift' | 'day';
  shift_id: string | null;
  business_date: string;
  generated_at: string;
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

export interface AccountingExport {
  id: string;
  target: AccountingTarget;
  from: string;
  to: string;
  status: 'sent' | 'failed';
  invoice_count: number;
  total_cents: number;
  /** Where the file is in the bucket, null when the export has none. */
  file_key: string | null;
  created_at: string;
}

/** An invoice as the accounting systems get it. */
export interface ExportInvoice {
  number: string;
  date: string;
  kind: string;
  rectifies: string | null;
  base_cents: number;
  vat_cents: number;
  total_cents: number;
  vat_lines: VatLine[];
  customer_name: string | null;
  customer_nif: string | null;
}

/** The period a Z report adds up: the time between two shift closings, or one business date. */
export type Window = { kind: 'time'; after: Date | null; upTo: Date } | { kind: 'date'; date: string };
