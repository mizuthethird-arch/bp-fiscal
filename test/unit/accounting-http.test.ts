import { describe, expect, it, vi } from 'vitest';
import { createHttpAccountingClient } from '../../src/adapters/accounting-http.js';

const invoices = [
  {
    number: 'S-1',
    date: '2026-12-05',
    kind: 'simplified',
    rectifies: null,
    base_cents: 1000,
    vat_cents: 100,
    total_cents: 1100,
    customer_name: null,
    customer_nif: null,
  },
];

describe('createHttpAccountingClient', () => {
  it('posts the period and the invoices as JSON to the path of the target', async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response('{}')));
    await createHttpAccountingClient({
      url: 'http://acc.test/accounting',
      fetcher: fetcher as unknown as typeof fetch,
    }).send('a3', { from: '2026-12-01', to: '2026-12-31' }, invoices);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://acc.test/accounting/a3');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ from: '2026-12-01', to: '2026-12-31', invoices });
  });

  it('rejects when the system does not answer 2xx', async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response('no', { status: 503 })));
    await expect(
      createHttpAccountingClient({ url: 'http://acc.test', fetcher: fetcher as unknown as typeof fetch }).send(
        'holded',
        { from: 'a', to: 'b' },
        [],
      ),
    ).rejects.toThrow('holded answered 503');
  });

  it('rejects when the system cannot be reached', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('down')));
    await expect(
      createHttpAccountingClient({ url: 'http://acc.test', fetcher: fetcher as unknown as typeof fetch }).send(
        'holded',
        { from: 'a', to: 'b' },
        [],
      ),
    ).rejects.toThrow('down');
  });

  it('uses the global fetch by default', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await createHttpAccountingClient({ url: 'http://acc.test' }).send('holded', { from: 'a', to: 'b' }, []);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
