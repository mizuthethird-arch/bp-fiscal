import { a3File, csvFile } from '../domain/export-files.js';
import type { AccountingExporter } from '../ports/accounting.js';
import type { ObjectStore } from '../ports/object-store.js';

/** An exporter that writes the period to the bucket: the A3 file for the a3 target, a CSV for every other one. */
export function createFileAccountingExporter(settings: {
  store: Pick<ObjectStore, 'put'>;
  a3CompanyCode: string;
}): AccountingExporter {
  return {
    async export({ id, target, from, to, invoices }) {
      const file = target === 'a3' ? a3File(settings.a3CompanyCode, invoices) : csvFile(invoices);
      const key = `accounting/${id}.${file.extension}`;
      const fileName = `facturas-${target}-${from}-${to}.${file.extension}`;
      await settings.store.put(key, file.body, file.contentType, fileName);
      return key;
    },
  };
}
