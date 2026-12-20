import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import type { AccountingExport, AccountingTarget } from '../domain/reports.js';
import type { AccountingClient } from '../ports/accounting.js';
import { invoicesForExport, lockExport, saveExport } from '../infrastructure/reports.repository.js';
import { audit, type Actor } from './actor.js';

export interface ExportInput {
  target: AccountingTarget;
  from: string;
  to: string;
}

export interface AccountingService {
  export(tx: PoolConnection, actor: Actor, input: ExportInput): Promise<AccountingExport>;
}

/**
 * Pushes the invoices of a period to an accounting system. A target and period that was sent answers the same export,
 * and one that failed is sent again. When the system rejects the push the export is saved as failed with the error kept
 * out of the answer, so staff see "failed" and can ask again.
 */
export function createAccountingService(settings: { client: AccountingClient; now: () => Date }): AccountingService {
  return {
    async export(tx, actor, input) {
      const existing = await lockExport(tx, input.target, input.from, input.to);
      if (existing?.status === 'sent') return existing;
      const invoices = await invoicesForExport(tx, input.from, input.to);
      let error: string | null = null;
      try {
        await settings.client.send(input.target, { from: input.from, to: input.to }, invoices);
      } catch (cause) {
        error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
      }
      const saved = await saveExport(tx, {
        id: existing?.id ?? randomUUID(),
        target: input.target,
        from: input.from,
        to: input.to,
        status: error === null ? 'sent' : 'failed',
        invoiceCount: invoices.length,
        totalCents: invoices.reduce((sum, invoice) => sum + invoice.total_cents, 0),
        createdAt: settings.now(),
        error,
      });
      await audit(tx, actor, {
        action: 'fiscal.accounting_export',
        entity: 'accounting_export',
        entityId: saved.id,
        data: { target: input.target, from: input.from, to: input.to, status: saved.status },
      });
      return saved;
    },
  };
}
