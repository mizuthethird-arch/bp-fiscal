import type { AccountingExporter } from '../ports/accounting.js';

/** An exporter that posts the period as JSON to `<url>/<target>`, for Holded or QuickBooks later (a WireMock stub now). */
export function createHttpAccountingExporter(settings: { url: string; fetcher?: typeof fetch }): AccountingExporter {
  const fetcher = settings.fetcher ?? fetch;
  return {
    async export({ target, from, to, invoices }) {
      if (target === 'csv') throw new Error('csv needs PROVIDER_ACCOUNTING=file');
      const response = await fetcher(`${settings.url}/${target}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, invoices }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`${target} answered ${String(response.status)}`);
      return null;
    },
  };
}
