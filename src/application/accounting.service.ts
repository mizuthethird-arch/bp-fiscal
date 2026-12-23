import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import type { AccountingExport, AccountingTarget } from '../domain/reports.js';
import { invoicesForExport, lockExport, saveExport } from '../infrastructure/reports.repository.js';
import type { AccountingExporter } from '../ports/accounting.js';
import type { ObjectStore } from '../ports/object-store.js';
import { audit, type Actor } from './actor.js';

export const LINK_SECONDS = 24 * 60 * 60;

export interface ExportInput {
  target: AccountingTarget;
  from: string;
  to: string;
}

export type ExportAnswer = Omit<AccountingExport, 'file_key'> & { download_url: string | null };

export interface AccountingService {
  export(tx: PoolConnection, actor: Actor, input: ExportInput): Promise<ExportAnswer>;
}

export interface AccountingSettings {
  exporter: AccountingExporter;
  store: Pick<ObjectStore, 'signedGetUrl'>;
  now: () => Date;
}

/**
 * Exports the invoices of a period. A target and period that was exported answers the same export with a new link, and
 * one that failed is tried again. A failure is saved with its error kept out of the answer, so staff see "failed" and
 * can ask again.
 */
export function createAccountingService(settings: AccountingSettings): AccountingService {
  async function answer({ file_key: key, ...saved }: AccountingExport): Promise<ExportAnswer> {
    if (key === null) return { ...saved, download_url: null };
    return { ...saved, download_url: await settings.store.signedGetUrl(key, LINK_SECONDS) };
  }

  return {
    async export(tx, actor, input) {
      const existing = await lockExport(tx, input.target, input.from, input.to);
      if (existing?.status === 'sent') return answer(existing);
      const id = existing?.id ?? randomUUID();
      const invoices = await invoicesForExport(tx, input.from, input.to);
      let fileKey: string | null = null;
      let error: string | null = null;
      try {
        fileKey = await settings.exporter.export({ id, ...input, invoices });
      } catch (cause) {
        error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
      }
      const saved = await saveExport(tx, {
        id,
        target: input.target,
        from: input.from,
        to: input.to,
        status: error === null ? 'sent' : 'failed',
        invoiceCount: invoices.length,
        totalCents: invoices.reduce((sum, invoice) => sum + invoice.total_cents, 0),
        fileKey,
        createdAt: settings.now(),
        error,
      });
      await audit(tx, actor, {
        action: 'fiscal.accounting_export',
        entity: 'accounting_export',
        entityId: saved.id,
        data: { target: input.target, from: input.from, to: input.to, status: saved.status },
      });
      return answer(saved);
    },
  };
}
