import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordHash } from '../src/domain/record-hash.js';
import {
  asStaff,
  clock,
  ISSUER_NIF,
  ORIGIN,
  resetFiscal,
  seedOrder,
  startIdentity,
  testApp,
  type Identity,
} from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let cashier: string;
let manager: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  cashier = await identity.sign(['payments.collect']);
  manager = await identity.sign(['payments.collect', 'fiscal.manage']);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

const app = () => testApp(identity, db.pool);
const issue = (orderId: string, body: object = { kind: 'simplified' }, token = cashier, key = randomUUID()) =>
  asStaff(app(), 'post', `/api/v1/orders/${orderId}/invoice`, token).set('Idempotency-Key', key).send(body);
const rectify = (id: string, body: object = { reason: 'Plato devuelto' }, token = manager, key = randomUUID()) =>
  asStaff(app(), 'post', `/api/v1/invoices/${id}/rectify`, token).set('Idempotency-Key', key).send(body);
const column = async (sql: string, ...args: unknown[]) => {
  const [rows] = await db.pool.query<RowDataPacket[]>(sql, args);
  return rows;
};

describe('POST /orders/{id}/invoice', () => {
  it('issues a simplified invoice with the VAT split, the first number, a hash and a QR', async () => {
    await seedOrder(db.pool, 'order-1', 2750);
    const res = await issue('order-1');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
    expect(res.body).toMatchObject({
      order_id: 'order-1',
      series: 'S',
      number: 1,
      kind: 'simplified',
      rectifies_id: null,
      base_cents: 2500,
      vat_cents: 250,
      total_cents: 2750,
      previous_hash: null,
      aeat_status: 'pending',
      customer: null,
    });
    expect(res.body.hash).toMatch(/^[0-9A-F]{64}$/);
    expect(res.body.hash).toBe(
      recordHash({
        issuerNif: ISSUER_NIF,
        series: 'S',
        number: 1,
        date: '2026-12-20',
        type: 'F2',
        vatCents: 250,
        totalCents: 2750,
        previousHash: null,
        generatedAt: '2026-12-20T10:00:00.000Z',
      }),
    );
    expect(res.body.qr_url).toBe(
      'https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR?nif=99999999R&numserie=S-1&fecha=20-12-2026&importe=27.50',
    );
  });

  it('issues a full invoice with the customer in the F series', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const res = await issue('order-1', { kind: 'full', customer: { name: 'Pesca Cea SL', nif: 'B15000001' } });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
    expect(res.body).toMatchObject({
      series: 'F',
      number: 1,
      kind: 'full',
      customer: { name: 'Pesca Cea SL', nif: 'B15000001' },
    });
  });

  it('ignores a customer on a simplified invoice', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const res = await issue('order-1', { kind: 'simplified', customer: { name: 'Pesca Cea SL', nif: 'B15000001' } });
    expect(res.body.customer).toBeNull();
  });

  it('chains each record to the hash of the previous one and numbers each series without gaps', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    await seedOrder(db.pool, 'order-2', 2200);
    await seedOrder(db.pool, 'order-3', 330);
    clock.at = new Date('2026-12-20T10:01:00.000Z');
    const first = await issue('order-1');
    clock.at = new Date('2026-12-20T10:02:00.000Z');
    const second = await issue('order-2');
    clock.at = new Date('2026-12-20T10:03:00.000Z');
    const third = await issue('order-3', { kind: 'full', customer: { name: 'A', nif: 'B15000001' } });
    expect([first.body.number, second.body.number, third.body.number]).toEqual([1, 2, 1]);
    expect(second.body.previous_hash).toBe(first.body.hash);
    expect(third.body.previous_hash).toBe(second.body.hash);
    expect(new Set([first.body.hash, second.body.hash, third.body.hash]).size).toBe(3);
  });

  it('keeps one chain and no repeated number when many invoices are issued at once', async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `order-${String(index)}`);
    for (const id of ids) await seedOrder(db.pool, id, 1000);
    const results = await Promise.all(ids.map((id) => issue(id)));
    expect(results.map((res) => res.status)).toEqual(ids.map(() => 200));
    const rows = await column(
      'SELECT number, hash, previous_hash FROM invoices i JOIN verifactu_records r ON r.invoice_id = i.id ORDER BY i.number',
    );
    expect(rows.map((row) => row['number'])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const hashes = new Set(rows.map((row) => row['hash']));
    const linked = rows.filter((row) => row['previous_hash'] === null || hashes.has(row['previous_hash']));
    expect(linked).toHaveLength(8);
    expect(new Set(rows.map((row) => row['previous_hash'])).size).toBe(8);
  });

  it('answers the same invoice when the order is asked again, even with another Idempotency-Key', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const first = await issue('order-1');
    const again = await issue('order-1');
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(await column('SELECT id FROM invoices')).toHaveLength(1);
  });

  it('replays the stored answer for the same Idempotency-Key and refuses another body with it', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const key = randomUUID();
    const first = await issue('order-1', { kind: 'simplified' }, cashier, key);
    expect((await issue('order-1', { kind: 'simplified' }, cashier, key)).body).toEqual(first.body);
    const reused = await issue('order-1', { kind: 'full', customer: { name: 'A', nif: 'B15000001' } }, cashier, key);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('idempotency_key_reused');
    expectMatchesOpenApi(reused, 'fiscal', 'postOrdersByIdInvoice');
  });

  it('answers 404 for an order that was never collected', async () => {
    const res = await issue('missing');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
  });

  it.each([
    ['not paid at all', 0],
    ['paid in part', 500],
  ])('answers 409 order_not_paid when the order is %s, and issues nothing', async (_name, paid) => {
    await seedOrder(db.pool, 'order-1', 1100, paid);
    const res = await issue('order-1');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_paid');
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
    expect(await column('SELECT id FROM invoices')).toHaveLength(0);
  });

  it('counts a refund against what is paid', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    await db.pool.query(
      "INSERT INTO fiscal_refunds (refund_id, payment_id, order_id, method, amount_cents, refunded_at) VALUES ('r1', 'pay-order-1', 'order-1', 'cash', 100, NOW())",
    );
    expect((await issue('order-1')).status).toBe(409);
  });

  it('answers 422 customer_required for a full invoice without customer', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const res = await issue('order-1', { kind: 'full' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('customer_required');
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
  });

  it.each([
    ['an unknown kind', { kind: 'ticket' }],
    ['no body', {}],
    ['an extra field', { kind: 'simplified', extra: 1 }],
    ['a short NIF', { kind: 'full', customer: { name: 'A', nif: '1' } }],
    ['an empty name', { kind: 'full', customer: { name: ' ', nif: 'B15000001' } }],
  ])('answers 422 validation_error for %s', async (_name, body) => {
    await seedOrder(db.pool, 'order-1', 1100);
    const res = await issue('order-1', body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'fiscal', 'postOrdersByIdInvoice');
  });

  it('answers 409 already_rectified when the invoice of the order was rectified', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const invoice = await issue('order-1');
    await rectify(invoice.body.id);
    const res = await issue('order-1');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('already_rectified');
  });

  it('queues fiscal.record_created and an audit entry in the same transaction', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const invoice = await issue('order-1');
    const events = await column('SELECT type, payload FROM outbox ORDER BY type');
    expect(events.map((row) => row['type'])).toEqual(['audit.entry', 'fiscal.record_created']);
    const created = events.find((row) => row['type'] === 'fiscal.record_created');
    expect((created?.['payload'] as { data: unknown }).data).toEqual({
      invoice_id: invoice.body.id,
      series: 'S',
      hash: invoice.body.hash,
    });
  });

  it('refuses a failed request without a trace: no invoice, no event, no counter move', async () => {
    await seedOrder(db.pool, 'order-1', 1100, 0);
    await issue('order-1');
    expect(await column('SELECT id FROM outbox')).toHaveLength(0);
    expect((await column('SELECT last_number FROM invoice_counters WHERE series = ?', 'S'))[0]?.['last_number']).toBe(
      0,
    );
  });

  it('needs the Idempotency-Key header', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const res = await asStaff(app(), 'post', '/api/v1/orders/order-1/invoice', cashier).send({ kind: 'simplified' });
    expect(res.status).toBe(400);
  });
});

describe('POST /invoices/{id}/rectify', () => {
  it('issues a corrective invoice with the amounts of the original turned negative', async () => {
    await seedOrder(db.pool, 'order-1', 2750);
    const original = await issue('order-1');
    clock.at = new Date('2026-12-20T11:00:00.000Z');
    const res = await rectify(original.body.id, { reason: 'Plato devuelto' });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'postInvoicesByIdRectify');
    expect(res.body).toMatchObject({
      order_id: 'order-1',
      series: 'R',
      number: 1,
      kind: 'rectifying',
      rectifies_id: original.body.id,
      base_cents: -2500,
      vat_cents: -250,
      total_cents: -2750,
      previous_hash: original.body.hash,
    });
  });

  it('keeps the customer of the original full invoice', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const original = await issue('order-1', { kind: 'full', customer: { name: 'Pesca Cea SL', nif: 'B15000001' } });
    const res = await rectify(original.body.id);
    expect(res.body.customer).toEqual({ name: 'Pesca Cea SL', nif: 'B15000001' });
  });

  it('answers 409 already_rectified the second time', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const original = await issue('order-1');
    await rectify(original.body.id);
    const res = await rectify(original.body.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('already_rectified');
    expectMatchesOpenApi(res, 'fiscal', 'postInvoicesByIdRectify');
  });

  it('answers 409 rectifying_invoice for a corrective invoice', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const original = await issue('order-1');
    const corrective = await rectify(original.body.id);
    const res = await rectify(corrective.body.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('rectifying_invoice');
  });

  it('rectifies once when two requests arrive together', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const original = await issue('order-1');
    const results = await Promise.all([rectify(original.body.id), rectify(original.body.id)]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await column("SELECT id FROM invoices WHERE kind = 'rectifying'")).toHaveLength(1);
  });

  it('answers 404 for an unknown invoice and for an id that is not a UUID', async () => {
    expect((await rectify(randomUUID())).status).toBe(404);
    const bad = await rectify('nope');
    expect(bad.status).toBe(404);
    expectMatchesOpenApi(bad, 'fiscal', 'postInvoicesByIdRectify');
  });

  it.each([{}, { reason: '' }, { reason: 'x'.repeat(201) }, { reason: 'ok', extra: true }])(
    'answers 422 for the body %j',
    async (body) => {
      await seedOrder(db.pool, 'order-1', 1100);
      const original = await issue('order-1');
      const res = await rectify(original.body.id, body);
      expect(res.status).toBe(422);
      expectMatchesOpenApi(res, 'fiscal', 'postInvoicesByIdRectify');
    },
  );
});

describe('GET /invoices', () => {
  async function issueMany(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      await seedOrder(db.pool, `order-${String(index)}`, 1000 + index);
      ids.push(((await issue(`order-${String(index)}`)).body as { id: string }).id);
    }
    return ids;
  }
  const list = (query = '', token = manager) => asStaff(app(), 'get', `/api/v1/invoices${query}`, token);

  it('lists the invoices newest first', async () => {
    const ids = await issueMany(3);
    const res = await list();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'getInvoices');
    expect(res.body.items.map((item: { id: string }) => item.id)).toEqual([...ids].reverse());
    expect(res.body.next_cursor).toBeNull();
  });

  it('pages with the cursor and ends with a null cursor', async () => {
    const ids = await issueMany(5);
    const first = await list('?limit=2');
    expect(first.body.items).toHaveLength(2);
    expect(first.body.next_cursor).not.toBeNull();
    const second = await list(`?limit=2&cursor=${String(first.body.next_cursor)}`);
    const third = await list(`?limit=2&cursor=${String(second.body.next_cursor)}`);
    const seen = [...first.body.items, ...second.body.items, ...third.body.items].map(
      (item: { id: string }) => item.id,
    );
    expect(seen).toEqual([...ids].reverse());
    expect(third.body.next_cursor).toBeNull();
  });

  it('filters by business date', async () => {
    await issueMany(2);
    clock.at = new Date('2026-12-22T10:00:00.000Z');
    await seedOrder(db.pool, 'late', 500);
    await issue('late');
    expect((await list('?from=2026-12-22')).body.items).toHaveLength(1);
    expect((await list('?to=2026-12-21')).body.items).toHaveLength(2);
    expect((await list('?from=2026-12-21&to=2026-12-21')).body.items).toHaveLength(0);
  });

  it.each([
    '?limit=0',
    '?limit=101',
    '?limit=x',
    '?cursor=abc',
    '?cursor=0',
    '?from=2026-13-01',
    '?from=yesterday',
    '?other=1',
  ])('answers 422 for the query %s', async (query) => {
    const res = await list(query);
    expect(res.status).toBe(422);
    expectMatchesOpenApi(res, 'fiscal', 'getInvoices');
  });
});

describe('GET /invoices/{id}/record', () => {
  it('shows the chained record of an invoice', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const invoice = await issue('order-1');
    const res = await asStaff(app(), 'get', `/api/v1/invoices/${String(invoice.body.id)}/record`, manager);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'getInvoicesByIdRecord');
    expect(res.body).toMatchObject({
      invoice_id: invoice.body.id,
      kind: 'alta',
      hash: invoice.body.hash,
      previous_hash: null,
      aeat_status: 'pending',
      submitted_at: null,
      aeat_message: null,
    });
  });

  it('shows when and how the AEAT answered a rejected record', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const invoice = await issue('order-1');
    await db.pool.query(
      "UPDATE verifactu_records SET aeat_status = 'rejected', submitted_at = '2026-12-20 10:05:00', aeat_message = 'NIF no censado'",
    );
    const res = await asStaff(app(), 'get', `/api/v1/invoices/${String(invoice.body.id)}/record`, manager);
    expectMatchesOpenApi(res, 'fiscal', 'getInvoicesByIdRecord');
    expect(res.body).toMatchObject({ aeat_status: 'rejected', aeat_message: 'NIF no censado' });
    expect(res.body.submitted_at).toMatch(/^2026-12-20T/);
  });

  it('answers 404 for an unknown invoice and an id that is not a UUID', async () => {
    for (const id of [randomUUID(), 'nope']) {
      const res = await asStaff(app(), 'get', `/api/v1/invoices/${id}/record`, manager);
      expect(res.status).toBe(404);
      expectMatchesOpenApi(res, 'fiscal', 'getInvoicesByIdRecord');
    }
  });
});

describe('access', () => {
  it('lets a cashier issue an invoice but not read the book, rectify or see a record', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    const invoice = await issue('order-1');
    expect((await asStaff(app(), 'get', '/api/v1/invoices', cashier)).status).toBe(403);
    expect((await rectify(invoice.body.id, { reason: 'x' }, cashier)).status).toBe(403);
    expect((await asStaff(app(), 'get', `/api/v1/invoices/${String(invoice.body.id)}/record`, cashier)).status).toBe(
      403,
    );
  });

  it('refuses a staff member without payments.collect on the invoice of an order', async () => {
    const waiter = await identity.sign(['orders.read']);
    expect((await issue('order-1', { kind: 'simplified' }, waiter)).status).toBe(403);
  });

  it('refuses a request without a session and a write without the CSRF pair', async () => {
    expect((await asStaff(app(), 'get', '/api/v1/invoices', 'bad')).status).toBe(401);
    const res = await asStaff(app(), 'post', '/api/v1/orders/order-1/invoice', cashier)
      .set('X-CSRF-Token', 'other')
      .set('Idempotency-Key', randomUUID())
      .send({ kind: 'simplified' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('refuses a write that has no CSRF header or no Origin', async () => {
    const base = () =>
      request(app())
        .post('/api/v1/orders/order-1/invoice')
        .set('Cookie', `__Host-bp_s_at=${cashier}; __Host-bp_csrf=fiscal-csrf`)
        .set('Idempotency-Key', randomUUID());
    expect((await base().set('Origin', ORIGIN).send({ kind: 'simplified' })).status).toBe(403);
    expect((await base().set('X-CSRF-Token', 'fiscal-csrf').send({ kind: 'simplified' })).status).toBe(403);
  });

  it('writes the audit entry with the staff id of the token, or the user id when the token has no stf or name', async () => {
    await seedOrder(db.pool, 'order-1', 1100);
    await seedOrder(db.pool, 'order-2', 1100);
    await issue('order-1');
    await issue('order-2', { kind: 'simplified' }, await identity.sign(['payments.collect'], {}));
    const entries = (
      await column("SELECT payload FROM outbox WHERE type = 'audit.entry' ORDER BY occurred_at, id")
    ).map((row) => (row['payload'] as { data: { actor_id: string } }).data.actor_id);
    expect(entries.sort()).toEqual(['22222222-2222-4222-8222-222222222222', 'user-1']);
  });

  it('never caches an answer', async () => {
    const res = await asStaff(app(), 'get', '/api/v1/invoices', manager);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('routes that wait for T221', () => {
  it('answers 404 to the Z report and the accounting export for staff who are allowed', async () => {
    const owner = await identity.sign(['shifts.manage', 'fiscal.manage']);
    const z = await asStaff(app(), 'post', '/api/v1/z-reports', owner).send({});
    const exportRes = await asStaff(app(), 'post', '/api/v1/accounting/exports', owner).send({});
    expect([z.status, exportRes.status]).toEqual([404, 404]);
  });
});
