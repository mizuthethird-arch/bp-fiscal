import type { AccountingTarget, ExportInvoice } from '../domain/reports.js';

export interface ExportJob {
  id: string;
  target: AccountingTarget;
  from: string;
  to: string;
  invoices: ExportInvoice[];
}

/** Delivers the invoices of a period to the accounting side. */
export interface AccountingExporter {
  /** Gives the key of the file it wrote, or null when it pushed the period to a system. It rejects when it fails. */
  export(job: ExportJob): Promise<string | null>;
}
