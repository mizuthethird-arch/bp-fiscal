export type AccountingTarget = 'holded' | 'a3' | 'quickbooks';

export interface ZVatLine {
  vat_rate_bp: number;
  base_cents: number;
  vat_cents: number;
}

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
  vat_lines: ZVatLine[];
}

export interface AccountingExport {
  id: string;
  target: AccountingTarget;
  from: string;
  to: string;
  status: 'sent' | 'failed';
  invoice_count: number;
  total_cents: number;
  created_at: string;
}

/** The period a Z report adds up: the time between two shift closings, or one business date. */
export type Window = { kind: 'time'; after: Date | null; upTo: Date } | { kind: 'date'; date: string };
