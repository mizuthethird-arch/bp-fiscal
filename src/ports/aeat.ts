import type { InvoiceType } from '../domain/record-hash.js';

export interface AeatRecord {
  series: string;
  number: number;
  date: string;
  type: InvoiceType;
  vatCents: number;
  totalCents: number;
  previousHash: string | null;
  hash: string;
  generatedAt: string;
}

export interface AeatAnswer {
  accepted: boolean;
  message: string | null;
}

/** Sends one Veri*factu record to the AEAT. It rejects when the AEAT cannot be reached or answers a SOAP fault. */
export interface AeatClient {
  submit(record: AeatRecord): Promise<AeatAnswer>;
}
