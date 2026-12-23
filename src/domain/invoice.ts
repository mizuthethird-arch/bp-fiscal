import type { InvoiceType } from './record-hash.js';
import type { VatLine } from './vat.js';

export type InvoiceKind = 'simplified' | 'full' | 'rectifying';
export type AeatStatus = 'pending' | 'accepted' | 'rejected';

export interface Invoice {
  id: string;
  order_id: string;
  series: string;
  number: number;
  kind: InvoiceKind;
  rectifies_id: string | null;
  issued_at: string;
  base_cents: number;
  vat_cents: number;
  total_cents: number;
  vat_lines: VatLine[];
  hash: string;
  previous_hash: string | null;
  qr_url: string;
  aeat_status: AeatStatus;
  customer: { name: string; nif: string } | null;
}

export interface VeriFactuRecord {
  id: string;
  invoice_id: string;
  kind: 'alta' | 'anulacion';
  hash: string;
  previous_hash: string | null;
  aeat_status: AeatStatus;
  submitted_at: string | null;
  aeat_message: string | null;
}

export const SERIES: Record<InvoiceKind, string> = { simplified: 'S', full: 'F', rectifying: 'R' };
export const AEAT_TYPE: Record<InvoiceKind, InvoiceType> = { simplified: 'F2', full: 'F1', rectifying: 'R1' };
