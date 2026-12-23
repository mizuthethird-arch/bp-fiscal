import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, clock, resetFiscal, seedOrder, startIdentity, testApp, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let cashier: string;
let manager: string;
let shifts: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  cashier = await identity.sign(['payments.collect']);
  manager = await identity.sign(['payments.collect', 'fiscal.manage']);
  shifts = await identity.sign(['shifts.manage']);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

const app = () => testApp(identity, db.pool);
const issue = (orderId: string, kind = 'simplified') =>
  asStaff(app(), 'post', `/api/v1/orders/${orderId}/invoice`, cashier)
    .set('Idempotency-Key', randomUUID())
    .send({ kind, ...(kind === 'full' ? { customer: { name: 'A', nif: 'B15000001' } } : {}) });
const zReport = (body: object, token = shifts, key = randomUUID()) =>
  asStaff(app(), 'post', '/api/v1/z-reports', token).set('Idempotency-Key', key).send(body);
const closeShift = (id: string, at: string) =>
  db.pool.query(
    'INSERT INTO fiscal_shifts (shift_id, closed_at, expected_cash_cents, counted_cash_cents) VALUES (?, ?, 0, 0)',
    [id, at],
  );
const closeDay = (date: string) =>
  db.pool.query("INSERT INTO fiscal_days (business_date, closed_at) VALUES (?, '2026-12-20 23:00:00')", [date]);
const addPayment = (id: string, method: string, cents: number, at: string, date = at.slice(0, 10)) =>
  db.pool.query(
    'INSERT INTO fiscal_payments (payment_id, order_id, method, amount_cents, paid_at, business_date) VALUES (?, ?, ?, ?, ?, ?)',
    [id, 'x', method, cents, at, date],
  );
const rows = async (sql: string) => (await db.pool.query<RowDataPacket[]>(sql))[0];

describe('POST /z-reports for a business day', () => {
  async function dayWithSales() {
    for (const [id, total] of [
      ['o1', 1100],
      ['o2', 2200],
      ['o3', 550],
    ] as const) {
      await seedOrder(db.pool, id, total);
      clock.at = new Date(`2026-12-20T1${String(id.slice(1))}:00:00.000Z`);
      await issue(id);
    }
    await addPayment('card-1', 'card_terminal', 2200, '2026-12-20 12:00:00');
    await addPayment('card-2', 'card', 300, '2026-12-20 12:30:00');
    await addPayment('other-day', 'cash', 999, '2026-12-19 12:00:00');
    await db.pool.query(
      "INSERT INTO fiscal_refunds (refund_id, payment_id, order_id, method, amount_cents, refunded_at, business_date) VALUES ('r1', 'pay-o1', 'o1', 'cash', 100, '2026-12-20 13:00:00', '2026-12-20')",
    );
    await closeDay('2026-12-20');
  }

  it('adds up the invoices, the VAT, the payments by method and the refunds of the date', async () => {
    await dayWithSales();
    clock.at = new Date('2026-12-20T22:00:00.000Z');
    const res = await zReport({ scope: 'day', business_date: '2026-12-20' });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'postZReports');
    expect(res.body).toMatchObject({
      scope: 'day',
      shift_id: null,
      business_date: '2026-12-20',
      generated_at: '2026-12-20T22:00:00.000Z',
      invoice_count: 3,
      first_number: 1,
      last_number: 3,
      base_cents: 3500,
      vat_cents: 350,
      total_cents: 3850,
      cash_cents: 1100 + 2200 + 550,
      card_cents: 2500,
      refunds_cents: 100,
      vat_lines: [{ vat_rate_bp: 1000, base_cents: 3500, vat_cents: 350 }],
    });
  });

  it('splits the VAT by rate, 10% and 21%, in cents', async () => {
    await seedOrder(db.pool, 'mixed', 2310, 2310, '2026-12-20 10:00:00', [
      { vat_rate_bp: 2100, total_cents: 1210 },
      { vat_rate_bp: 1000, total_cents: 1100 },
    ]);
    await seedOrder(db.pool, 'food', 550);
    const mixed = await issue('mixed');
    await issue('food');
    const lines = [
      { vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 },
      { vat_rate_bp: 2100, base_cents: 1000, vat_cents: 210 },
    ];
    expect(mixed.body).toMatchObject({ base_cents: 2000, vat_cents: 310, total_cents: 2310, vat_lines: lines });
    await closeDay('2026-12-20');
    const res = await zReport({ scope: 'day', business_date: '2026-12-20' });
    expectMatchesOpenApi(res, 'fiscal', 'postZReports');
    expect(res.body).toMatchObject({
      base_cents: 2500,
      vat_cents: 360,
      total_cents: 2860,
      cash_cents: 2860,
      vat_lines: [{ vat_rate_bp: 1000, base_cents: 1500, vat_cents: 150 }, lines[1]],
    });
  });

  it('keeps a sale after midnight in the business day that is still open', async () => {
    await seedOrder(db.pool, 'late', 1100);
    clock.at = new Date('2026-12-21T00:30:00.000Z');
    const invoice = await issue('late');
    expect(invoice.body.qr_url).toContain('fecha=21-12-2026');
    await closeDay('2026-12-20');
    await closeDay('2026-12-21');
    expect((await zReport({ scope: 'day', business_date: '2026-12-20' })).body.invoice_count).toBe(1);
    expect((await zReport({ scope: 'day', business_date: '2026-12-21' })).body.invoice_count).toBe(0);
  });

  it('counts a corrective invoice with its negative amounts and leaves the numbers of the ticket series alone', async () => {
    await dayWithSales();
    const first = (await rows('SELECT id FROM invoices ORDER BY number LIMIT 1'))[0]?.['id'];
    await asStaff(app(), 'post', `/api/v1/invoices/${String(first)}/rectify`, manager)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Devuelto' });
    const res = await zReport({ scope: 'day', business_date: '2026-12-20' });
    expect(res.body).toMatchObject({
      invoice_count: 4,
      first_number: 1,
      last_number: 3,
      total_cents: 3850 - 1100,
      base_cents: 3500 - 1000,
    });
  });

  it('answers zeroes and no VAT lines for a day with no sales', async () => {
    await closeDay('2026-12-21');
    const res = await zReport({ scope: 'day', business_date: '2026-12-21' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      invoice_count: 0,
      first_number: null,
      last_number: null,
      total_cents: 0,
      cash_cents: 0,
      card_cents: 0,
      refunds_cents: 0,
      vat_lines: [],
    });
  });

  it('answers the same report again, even after more sales, and for a new Idempotency-Key', async () => {
    await dayWithSales();
    const first = await zReport({ scope: 'day', business_date: '2026-12-20' });
    await seedOrder(db.pool, 'late', 1100);
    clock.at = new Date('2026-12-20T20:00:00.000Z');
    await issue('late');
    const again = await zReport({ scope: 'day', business_date: '2026-12-20' });
    expect(again.body).toEqual(first.body);
    expect(await rows('SELECT id FROM z_reports')).toHaveLength(1);
  });

  it('makes one report when two requests arrive together', async () => {
    await dayWithSales();
    const results = await Promise.all([
      zReport({ scope: 'day', business_date: '2026-12-20' }),
      zReport({ scope: 'day', business_date: '2026-12-20' }),
    ]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect(results[0]?.body.id).toBe(results[1]?.body.id);
    expect(await rows('SELECT id FROM z_reports')).toHaveLength(1);
  });

  it('answers 409 period_not_closed for a day that is not closed, and saves nothing', async () => {
    const res = await zReport({ scope: 'day', business_date: '2026-12-20' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('period_not_closed');
    expectMatchesOpenApi(res, 'fiscal', 'postZReports');
    expect(await rows('SELECT id FROM z_reports')).toHaveLength(0);
  });
});

describe('POST /z-reports for a shift', () => {
  it('adds up what happened between the previous closing and this one', async () => {
    await closeShift('morning', '2026-12-20 12:00:00');
    await closeShift('evening', '2026-12-20 20:00:00');
    await seedOrder(db.pool, 'a', 1100, 1100, '2026-12-20 09:00:00');
    await seedOrder(db.pool, 'b', 2200, 2200, '2026-12-20 15:00:00');
    await seedOrder(db.pool, 'c', 550, 550, '2026-12-20 21:00:00');
    await db.pool.query("UPDATE fiscal_payments SET method = 'card_terminal' WHERE order_id = 'b'");
    for (const [id, at] of [
      ['a', '2026-12-20T09:00:00.000Z'],
      ['b', '2026-12-20T15:00:00.000Z'],
      ['c', '2026-12-20T21:00:00.000Z'],
    ] as const) {
      clock.at = new Date(at);
      await issue(id);
    }

    const morning = await zReport({ scope: 'shift', shift_id: 'morning' });
    expect(morning.status).toBe(200);
    expectMatchesOpenApi(morning, 'fiscal', 'postZReports');
    expect(morning.body).toMatchObject({
      scope: 'shift',
      shift_id: 'morning',
      business_date: '2026-12-20',
      invoice_count: 1,
      total_cents: 1100,
      first_number: 1,
      last_number: 1,
      cash_cents: 1100,
      card_cents: 0,
    });
    const evening = await zReport({ scope: 'shift', shift_id: 'evening' });
    expect(evening.body).toMatchObject({
      invoice_count: 1,
      total_cents: 2200,
      first_number: 2,
      last_number: 2,
      card_cents: 2200,
    });
    expect(evening.body.cash_cents).toBe(0);
  });

  it('dates a shift that closes after 02:00 on the day it started', async () => {
    await seedOrder(db.pool, 'a', 1100, 1100, '2026-12-20 20:00:00');
    clock.at = new Date('2026-12-20T23:40:00.000Z');
    await issue('a');
    await closeShift('night', '2026-12-21 01:30:00');
    const res = await zReport({ scope: 'shift', shift_id: 'night' });
    expect(res.body).toMatchObject({ business_date: '2026-12-20', invoice_count: 1, cash_cents: 1100 });
  });

  it('answers 409 period_not_closed for a shift that never closed', async () => {
    const res = await zReport({ scope: 'shift', shift_id: 'open' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('period_not_closed');
  });

  it('answers the same report for the same shift', async () => {
    await closeShift('s1', '2026-12-20 12:00:00');
    const first = await zReport({ scope: 'shift', shift_id: 's1' });
    expect((await zReport({ scope: 'shift', shift_id: 's1' })).body).toEqual(first.body);
  });
});

describe('POST /z-reports checks', () => {
  it.each([
    ['no scope', {}],
    ['an unknown scope', { scope: 'week' }],
    ['a shift without id', { scope: 'shift' }],
    ['a day without date', { scope: 'day' }],
    ['a bad date', { scope: 'day', business_date: '2026-13-40' }],
    ['a shift with a date', { scope: 'shift', shift_id: 's', business_date: '2026-12-20' }],
    ['an empty shift id', { scope: 'shift', shift_id: ' ' }],
  ])('answers 422 for %s', async (_name, body) => {
    const res = await zReport(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'fiscal', 'postZReports');
  });

  it('needs shifts.manage, a session and the CSRF pair', async () => {
    expect((await zReport({ scope: 'day', business_date: '2026-12-20' }, cashier)).status).toBe(403);
    expect((await zReport({ scope: 'day', business_date: '2026-12-20' }, manager)).status).toBe(403);
    expect((await zReport({ scope: 'day', business_date: '2026-12-20' }, 'bad')).status).toBe(401);
    const noCsrf = await asStaff(app(), 'post', '/api/v1/z-reports', shifts)
      .set('X-CSRF-Token', 'other')
      .set('Idempotency-Key', randomUUID())
      .send({ scope: 'day', business_date: '2026-12-20' });
    expect(noCsrf.status).toBe(403);
  });

  it('replays the stored answer for the same key and refuses another body with it', async () => {
    await closeDay('2026-12-20');
    const key = randomUUID();
    const first = await zReport({ scope: 'day', business_date: '2026-12-20' }, shifts, key);
    expect((await zReport({ scope: 'day', business_date: '2026-12-20' }, shifts, key)).body).toEqual(first.body);
    const reused = await zReport({ scope: 'day', business_date: '2026-12-21' }, shifts, key);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('idempotency_key_reused');
  });

  it('writes an audit entry for the report', async () => {
    await closeDay('2026-12-20');
    await zReport({ scope: 'day', business_date: '2026-12-20' });
    const entries = await rows("SELECT payload FROM outbox WHERE type = 'audit.entry'");
    expect((entries[0]?.['payload'] as { data: { action: string } }).data.action).toBe('fiscal.z_report_generated');
  });
});
