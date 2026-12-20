import type { ExportInvoice } from '../infrastructure/reports.repository.js';
import type { AccountingTarget } from '../domain/reports.js';

/** Sends the invoices of a period to an accounting system (Holded, A3 or QuickBooks). It rejects when the system does not accept them. */
export interface AccountingClient {
  send(target: AccountingTarget, period: { from: string; to: string }, invoices: ExportInvoice[]): Promise<void>;
}
