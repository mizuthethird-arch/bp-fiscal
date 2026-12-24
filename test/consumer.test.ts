import { randomUUID } from 'node:crypto';
import { createBroker, createLogger, runMigrations, type Broker } from '@barpraza/service-kit';
import {
  expectEventMatches,
  startMysql,
  startRabbit,
  type MysqlHandle,
  type RabbitHandle,
  type TestDatabase,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFiscalConsumer } from '../src/consumers/fiscal.consumer.js';
import { resetFiscal } from './helpers.js';

let mysql: MysqlHandle;
let rabbit: RabbitHandle;
let db: TestDatabase;
let broker: Broker;
let stop: () => Promise<void>;
const errors: unknown[] = [];

const envelope = (type: string, producer: string, data: object, occurredAt = '2026-12-20T10:00:00.000Z') => ({
  id: randomUUID(),
  type,
  occurred_at: occurredAt,
  producer,
  venue_id: 'venue-1',
  data,
});

async function send(event: { id: string; type: string }) {
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', event.type, Buffer.from(JSON.stringify(event)), {
    persistent: true,
    messageId: event.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
  await channel.close();
}

async function publish(event: { id: string; type: string }) {
  expectEventMatches(event, event.type);
  await send(event);
}

async function rows(table: string): Promise<RowDataPacket[]> {
  const [found] = await db.pool.query<RowDataPacket[]>(`SELECT * FROM ${table}`);
  return found;
}

async function until(table: string, count = 1): Promise<RowDataPacket[]> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const found = await rows(table);
    if (found.length >= count) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no rows in ${table}`);
}

beforeAll(async () => {
  mysql = await startMysql();
  rabbit = await startRabbit();
  db = await mysql.createDatabase();
  await runMigrations(db.pool, 'migrations');
  broker = createBroker(rabbit.url, { declareExchanges: true });
  const logger = {
    ...createLogger('silent'),
    error: vi.fn((...args: unknown[]) => errors.push(args)),
  } as unknown as ReturnType<typeof createLogger>;
  stop = (await startFiscalConsumer({ broker, pool: db.pool, logger })).stop;
});
afterAll(async () => {
  await stop();
  await broker.close();
  await db.drop();
  await rabbit.stop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

describe('fiscal.events consumer', () => {
  it('stores a collected order with its business date in Madrid', async () => {
    await publish(
      envelope(
        'order.collected',
        'ordering',
        {
          order_id: 'o1',
          customer_id: null,
          total_cents: 2750,
          vat_lines: [
            { vat_rate_bp: 1000, total_cents: 2200 },
            { vat_rate_bp: 2100, total_cents: 550 },
          ],
        },
        '2026-12-20T23:30:00.000Z',
      ),
    );
    const [order] = await until('fiscal_orders');
    expect(order).toMatchObject({
      order_id: 'o1',
      total_cents: 2750,
      vat_lines: [
        { vat_rate_bp: 1000, total_cents: 2200 },
        { vat_rate_bp: 2100, total_cents: 550 },
      ],
    });
    expect(String(order?.['business_date'])).toContain('2026');
    const [date] = (
      await db.pool.query<RowDataPacket[]>("SELECT DATE_FORMAT(business_date, '%Y-%m-%d') AS d FROM fiscal_orders")
    )[0];
    expect(date?.['d']).toBe('2026-12-20');
  });

  it('stores a payment, a refund, a shift and a closed day', async () => {
    await publish(
      envelope('payment.succeeded', 'payments', {
        payment_id: 'p1',
        order_id: 'o1',
        method: 'cash',
        amount_cents: 1000,
      }),
    );
    await publish(
      envelope('payment.refunded', 'payments', {
        refund_id: 'r1',
        payment_id: 'p1',
        order_id: 'o1',
        method: 'cash',
        amount_cents: 300,
      }),
    );
    await publish(
      envelope('shift.closed', 'payments', { shift_id: 's1', expected_cash_cents: 5000, counted_cash_cents: 4990 }),
    );
    await publish(envelope('business_day.closed', 'ops', { venue_id: 'venue-1', business_date: '2026-12-20' }));
    const [payment] = await until('fiscal_payments');
    expect(payment).toMatchObject({ payment_id: 'p1', method: 'cash', amount_cents: 1000 });
    expect((await until('fiscal_refunds'))[0]).toMatchObject({ refund_id: 'r1', amount_cents: 300 });
    expect((await until('fiscal_shifts'))[0]).toMatchObject({
      shift_id: 's1',
      expected_cash_cents: 5000,
      counted_cash_cents: 4990,
    });
    expect(await until('fiscal_days')).toHaveLength(1);
  });

  it('stores a repeated event once', async () => {
    const event = envelope('payment.succeeded', 'payments', {
      payment_id: 'p1',
      order_id: 'o1',
      method: 'card_terminal',
      amount_cents: 1000,
    });
    await publish(event);
    await publish(event);
    await publish(
      envelope('payment.succeeded', 'payments', {
        payment_id: 'p1',
        order_id: 'o1',
        method: 'card_terminal',
        amount_cents: 1000,
      }),
    );
    await publish(
      envelope('shift.closed', 'payments', { shift_id: 'sync', expected_cash_cents: 0, counted_cash_cents: 0 }),
    );
    await until('fiscal_shifts');
    expect(await rows('fiscal_payments')).toHaveLength(1);
  });

  it('keeps the first closing of a shift that is closed twice', async () => {
    const closed = (counted: number, at: string) =>
      envelope(
        'shift.closed',
        'payments',
        { shift_id: 's1', expected_cash_cents: 5000, counted_cash_cents: counted },
        at,
      );
    await publish(closed(5000, '2026-12-20T22:00:00.000Z'));
    await publish(closed(100, '2026-12-20T23:00:00.000Z'));
    await publish(envelope('business_day.closed', 'ops', { venue_id: 'venue-1', business_date: '2026-12-20' }));
    await until('fiscal_days');
    expect(await rows('fiscal_shifts')).toMatchObject([{ shift_id: 's1', counted_cash_cents: 5000 }]);
  });

  it('logs an event whose data does not match the contract and keeps working', async () => {
    await send(envelope('order.collected', 'ordering', { order_id: 'bad' }));
    for (let attempt = 0; attempt < 100 && errors.length === 0; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(errors.length).toBeGreaterThan(0);
    errors.length = 0;
  });

  it('ignores events it is not bound to without failing', async () => {
    await publish(envelope('order.collected', 'ordering', { order_id: 'o2', customer_id: null, total_cents: 100 }));
    await until('fiscal_orders');
    expect(errors).toHaveLength(0);
  });
});
