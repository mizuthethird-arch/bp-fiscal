import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountingExporter } from '../src/ports/accounting.js';
import { asStaff, clock, resetFiscal, seedOrder, startIdentity, testApp, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;
let cashier: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.sign(['payments.collect', 'fiscal.manage']);
  cashier = await identity.sign(['payments.collect']);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

const send = vi.fn<AccountingExporter['export']>();
const exporter: AccountingExporter = { export: (job) => send(job) };
const app = () => testApp(identity, db.pool, exporter);
const push = (body: object, token = manager, key = randomUUID()) =>
  asStaff(app(), 'post', '/api/v1/accounting/exports', token).set('Idempotency-Key', key).send(body);
const period = { target: 'holded', from: '2026-12-01', to: '2026-12-31' };
const rows = async (sql: string) => (await db.pool.query<RowDataPacket[]>(sql))[0];

async function issue(orderId: string, total: number, date: string, kind = 'simplified'): Promise<string> {
  await seedOrder(db.pool, orderId, total);
  clock.at = new Date(`${date}T10:00:00.000Z`);
  const res = await asStaff(app(), 'post', `/api/v1/orders/${orderId}/invoice`, cashier)
    .set('Idempotency-Key', randomUUID())
    .send({ kind, ...(kind === 'full' ? { customer: { name: 'Pesca Cea SL', nif: 'B15000001' } } : {}) });
  return String(res.body.id);
}

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue(null);
});

describe('POST /accounting/exports', () => {
  it('sends the invoices of the period, in order, with the corrective one pointing at its original', async () => {
    const first = await issue('o1', 1100, '2026-12-05');
    await issue('o2', 2200, '2026-12-10', 'full');
    await issue('o3', 330, '2027-01-02');
    clock.at = new Date('2026-12-12T10:00:00.000Z');
    await asStaff(app(), 'post', `/api/v1/invoices/${first}/rectify`, manager)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Devuelto' });
    const res = await push(period);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'postAccountingExports');
    expect(res.body).toMatchObject({
      target: 'holded',
      from: '2026-12-01',
      to: '2026-12-31',
      status: 'sent',
      invoice_count: 2 + 1 - 1 + 1,
      total_cents: 1100 + 2200 - 1100,
    });
    const job = send.mock.calls[0]?.[0];
    expect(job).toMatchObject({ id: res.body.id, ...period });
    const invoices = job?.invoices;
    expect(invoices?.map((invoice) => [invoice.number, invoice.kind, invoice.rectifies])).toEqual([
      ['S-1', 'simplified', null],
      ['F-1', 'full', null],
      ['R-1', 'rectifying', 'S-1'],
    ]);
    expect(invoices?.[1]).toMatchObject({
      customer_name: 'Pesca Cea SL',
      customer_nif: 'B15000001',
      date: '2026-12-10',
      total_cents: 2200,
    });
  });

  it('sends nothing but still answers an export with no invoices', async () => {
    const res = await push({ target: 'a3', from: '2026-11-01', to: '2026-11-30' });
    expect(res.body).toMatchObject({ status: 'sent', invoice_count: 0, total_cents: 0 });
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['csv', 'holded', 'a3', 'quickbooks'])('accepts %s as the target', async (target) => {
    expect((await push({ ...period, target })).body.target).toBe(target);
  });

  it('answers the same export for the same target and period and does not send again', async () => {
    const first = await push(period);
    const again = await push(period);
    expect(again.body).toEqual(first.body);
    expect(send).toHaveBeenCalledOnce();
    expect(await rows('SELECT id FROM accounting_exports')).toHaveLength(1);
    await push({ ...period, target: 'quickbooks' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('saves a failed export when the system rejects it, keeps the error out of the answer and sends again on the next ask', async () => {
    send.mockRejectedValueOnce(new Error('holded answered 503'));
    const failed = await push(period);
    expect(failed.status).toBe(200);
    expect(failed.body.status).toBe('failed');
    expect(JSON.stringify(failed.body)).not.toContain('503');
    expect((await rows('SELECT error FROM accounting_exports'))[0]?.['error']).toBe('holded answered 503');
    const retried = await push(period);
    expect(retried.body).toMatchObject({ status: 'sent', id: failed.body.id });
    expect(send).toHaveBeenCalledTimes(2);
    expect(await rows('SELECT id FROM accounting_exports')).toHaveLength(1);
  });

  it('keeps the text of a thrown value that is not an Error', async () => {
    send.mockRejectedValueOnce('boom');
    await push(period);
    expect((await rows('SELECT error FROM accounting_exports'))[0]?.['error']).toBe('boom');
  });

  it('sends once when two requests arrive together', async () => {
    const results = await Promise.all([push(period), push(period)]);
    expect(results[0]?.body.id).toBe(results[1]?.body.id);
    expect(send).toHaveBeenCalledOnce();
  });

  it('answers a new 24 hour link to the file each time, and none when it failed or was pushed', async () => {
    expect((await push(period)).body.download_url).toBeNull();
    send.mockRejectedValueOnce(new Error('bucket down'));
    const csv = { ...period, target: 'csv' };
    expect((await push(csv)).body).toMatchObject({ status: 'failed', download_url: null });
    send.mockResolvedValueOnce('accounting/x.csv');
    const link = 'https://files.test/accounting/x.csv?expires=86400';
    const first = await push(csv);
    expect(first.body.download_url).toBe(link);
    expectMatchesOpenApi(first, 'fiscal', 'postAccountingExports');
    expect((await push(csv)).body.download_url).toBe(link);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['no body', {}],
    ['an unknown target', { ...period, target: 'sage' }],
    ['a bad date', { ...period, from: '2026-02-30' }],
    ['a period that ends before it starts', { ...period, from: '2026-12-31', to: '2026-12-01' }],
    ['a period of more than a year', { ...period, from: '2025-01-01', to: '2026-12-31' }],
    ['an extra field', { ...period, extra: 1 }],
  ])('answers 422 for %s', async (_name, body) => {
    const res = await push(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'fiscal', 'postAccountingExports');
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts a period of exactly one year', async () => {
    expect((await push({ ...period, from: '2026-01-01', to: '2026-12-31' })).status).toBe(200);
  });

  it('needs fiscal.manage, a session and the CSRF pair', async () => {
    expect((await push(period, cashier)).status).toBe(403);
    expect((await push(period, 'bad')).status).toBe(401);
    const noCsrf = await asStaff(app(), 'post', '/api/v1/accounting/exports', manager)
      .set('X-CSRF-Token', 'other')
      .set('Idempotency-Key', randomUUID())
      .send(period);
    expect(noCsrf.status).toBe(403);
  });

  it('writes an audit entry and replays the answer for the same key', async () => {
    const key = randomUUID();
    const first = await push(period, manager, key);
    expect((await push(period, manager, key)).body).toEqual(first.body);
    const entries = await rows("SELECT payload FROM outbox WHERE type = 'audit.entry'");
    expect(entries).toHaveLength(1);
    expect((entries[0]?.['payload'] as { data: { action: string; data: { status: string } } }).data).toMatchObject({
      action: 'fiscal.accounting_export',
      data: { status: 'sent' },
    });
  });
});
