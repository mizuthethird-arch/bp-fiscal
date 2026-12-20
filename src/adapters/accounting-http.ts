import type { AccountingClient } from '../ports/accounting.js';

/** An accounting client that posts the period as JSON to `<url>/<target>` (the WireMock mock in development). */
export function createHttpAccountingClient(settings: { url: string; fetcher?: typeof fetch }): AccountingClient {
  const fetcher = settings.fetcher ?? fetch;
  return {
    async send(target, period, invoices) {
      const response = await fetcher(`${settings.url}/${target}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: period.from, to: period.to, invoices }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`${target} answered ${String(response.status)}`);
    },
  };
}
