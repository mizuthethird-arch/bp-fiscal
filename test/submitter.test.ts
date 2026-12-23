import { randomUUID } from 'node:crypto';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubmitter, createSubmitWorker } from '../src/application/submitter.js';
import type { AeatClient, AeatRecord } from '../src/ports/aeat.js';
import { asStaff, resetFiscal, seedOrder, startIdentity, testApp, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let cashier: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  cashier = await identity.sign(['payments.collect']);
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

async function issueInvoices(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await seedOrder(db.pool, `order-${String(index)}`, 1100);
    await asStaff(testApp(identity, db.pool), 'post', `/api/v1/orders/order-${String(index)}/invoice`, cashier)
      .set('Idempotency-Key', randomUUID())
      .send({ kind: 'simplified' });
  }
}
const records = async () => {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT s.*, i.number FROM verifactu_submissions s JOIN verifactu_records r ON r.id = s.record_id JOIN invoices i ON i.id = r.invoice_id ORDER BY i.number',
  );
  return rows;
};
const now = () => new Date('2026-12-20T10:05:00.000Z');

describe('createSubmitter', () => {
  it('sends the pending records in chain order and marks them accepted', async () => {
    await issueInvoices(2);
    const sent: AeatRecord[] = [];
    const client: AeatClient = {
      submit: (record) => {
        sent.push(record);
        return Promise.resolve({ accepted: true, message: null });
      },
    };
    expect(await createSubmitter({ pool: db.pool, client, now }).submitPending()).toBe(2);
    expect(sent.map((record) => record.number)).toEqual([1, 2]);
    expect(sent[0]).toMatchObject({
      series: 'S',
      date: '2026-12-20',
      type: 'F2',
      vatCents: 100,
      vatLines: [{ vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 }],
      totalCents: 1100,
      previousHash: null,
    });
    expect(sent[1]?.previousHash).toBe(sent[0]?.hash);
    const rows = await records();
    expect(rows.map((row) => row['aeat_status'])).toEqual(['accepted', 'accepted']);
    expect(rows[0]?.['submitted_at']).toEqual(now());
    expect(rows[0]?.['attempts']).toBe(1);
  });

  it('marks a record the AEAT turned down as rejected with its message', async () => {
    await issueInvoices(1);
    const client: AeatClient = { submit: () => Promise.resolve({ accepted: false, message: 'NIF no censado' }) };
    await createSubmitter({ pool: db.pool, client, now }).submitPending();
    const [row] = await records();
    expect(row).toMatchObject({ aeat_status: 'rejected', aeat_message: 'NIF no censado' });
  });

  it('leaves the record pending, keeps the error and stops the round when the AEAT is down', async () => {
    await issueInvoices(2);
    const submit = vi.fn(() => Promise.reject(new Error('ECONNREFUSED')));
    expect(await createSubmitter({ pool: db.pool, client: { submit }, now }).submitPending()).toBe(0);
    expect(submit).toHaveBeenCalledOnce();
    const rows = await records();
    expect(rows.map((row) => row['aeat_status'])).toEqual(['pending', 'pending']);
    expect(rows[0]).toMatchObject({ aeat_message: 'ECONNREFUSED', attempts: 1 });
    expect(rows[1]?.['attempts']).toBe(0);
  });

  it('keeps the text of a thrown value that is not an Error', async () => {
    await issueInvoices(1);
    await createSubmitter({ pool: db.pool, client: { submit: () => Promise.reject('boom') }, now }).submitPending();
    expect((await records())[0]?.['aeat_message']).toBe('boom');
  });

  it('sends every record in order after an outage of many rounds, with the chain intact', async () => {
    await issueInvoices(3);
    const sent: AeatRecord[] = [];
    let down = true;
    const client: AeatClient = {
      submit: (record) => {
        if (down) return Promise.reject(new Error('503'));
        sent.push(record);
        return Promise.resolve({ accepted: true, message: null });
      },
    };
    const submitter = createSubmitter({ pool: db.pool, client, now });
    for (let round = 0; round < 12; round += 1) expect(await submitter.submitPending()).toBe(0);
    down = false;
    expect(await submitter.submitPending()).toBe(3);
    expect(sent.map((record) => record.number)).toEqual([1, 2, 3]);
    expect(sent.slice(1).map((record) => record.previousHash)).toEqual(sent.slice(0, 2).map((record) => record.hash));
    const [events] = await db.pool.query<RowDataPacket[]>("SELECT id FROM outbox WHERE type = 'fiscal.record_created'");
    expect(events).toHaveLength(3);
  });

  it('does not send a settled record again', async () => {
    await issueInvoices(1);
    const submit = vi.fn(() => Promise.resolve({ accepted: true, message: null }));
    const submitter = createSubmitter({ pool: db.pool, client: { submit }, now });
    await submitter.submitPending();
    await submitter.submitPending();
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe('createSubmitWorker', () => {
  it('runs the submitter on every tick, never twice at once, and reports a failure', async () => {
    vi.useFakeTimers();
    let release: () => void = () => undefined;
    const submitPending = vi
      .fn<() => Promise<number>>()
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(0))))
      .mockRejectedValueOnce(new Error('failed'));
    const onError = vi.fn();
    const worker = createSubmitWorker({ submitter: { submitPending }, pollMs: 100, onError });
    worker.start();
    await vi.advanceTimersByTimeAsync(350);
    expect(submitPending).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(submitPending).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'failed' }));
    await worker.stop();
    vi.useRealTimers();
  });

  it('can stop before it started', async () => {
    await createSubmitWorker({
      submitter: { submitPending: () => Promise.resolve(0) },
      pollMs: 100,
      onError: vi.fn(),
    }).stop();
  });
});
