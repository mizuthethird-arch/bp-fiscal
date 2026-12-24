import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileAccountingExporter } from '../src/adapters/accounting-file.js';
import { createAccountingService, type ExportInput } from '../src/application/accounting.service.js';
import { forgetOldExports } from '../src/application/retention.js';
import type { ObjectStore } from '../src/ports/object-store.js';
import {
  asStaff,
  fakeStore,
  resetFiscal,
  seedOrder,
  STAFF_ID,
  startIdentity,
  testApp,
  VENUE_ID,
  type Identity,
} from './helpers.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-20T10:00:00.000Z');
const LIMIT = new Date(NOW.getTime() - 7 * DAY_MS);
const PAST_LIMIT = new Date(LIMIT.getTime() - 1);
const LONG_AGO = new Date('2025-01-01T10:00:00.000Z');

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});

const remove = vi.fn<ObjectStore['remove']>();
const forget = (days = 7, now = NOW) => forgetOldExports({ pool: db.pool, store: { remove }, days }, now);
const rows = async (sql: string) => (await db.pool.query<RowDataPacket[]>(sql))[0];

beforeEach(async () => {
  await resetFiscal(db.pool);
  remove.mockReset();
  remove.mockResolvedValue(undefined);
});

const addExport = (from_date: string, file_key: string | null, created_at: Date) =>
  db.pool.query('INSERT INTO accounting_exports SET ?', [
    {
      id: randomUUID(),
      target: 'csv',
      from_date,
      to_date: '2026-12-31',
      status: file_key === null ? 'failed' : 'sent',
      invoice_count: 0,
      total_cents: 0,
      file_key,
      created_at,
    },
  ]);

const filesLeft = async () =>
  (await rows('SELECT file_key FROM accounting_exports ORDER BY from_date')).map((row) => row['file_key'] as unknown);

async function issueInvoice(): Promise<void> {
  await seedOrder(db.pool, 'o1', 1100);
  const res = await asStaff(
    testApp(identity, db.pool),
    'post',
    '/api/v1/orders/o1/invoice',
    await identity.sign(['payments.collect']),
  )
    .set('Idempotency-Key', randomUUID())
    .send({ kind: 'simplified' });
  expect(res.body.id).toEqual(expect.any(String));
}

describe('forgetOldExports', () => {
  it('removes the file and the row of each export made before the limit', async () => {
    await addExport('2026-12-01', 'accounting/old.csv', LONG_AGO);
    await addExport('2026-12-02', 'accounting/past-limit.csv', PAST_LIMIT);
    expect(await forget()).toEqual({ exports: 2 });
    expect(remove.mock.calls.map(([key]) => key).sort()).toEqual(['accounting/old.csv', 'accounting/past-limit.csv']);
    expect(await filesLeft()).toEqual([]);
  });

  it('keeps exports without a file and the ones made at the limit or later', async () => {
    await addExport('2026-12-01', null, LONG_AGO);
    await addExport('2026-12-02', 'accounting/at-limit.csv', LIMIT);
    await addExport('2026-12-03', 'accounting/recent.csv', NOW);
    expect(await forget()).toEqual({ exports: 0 });
    expect(remove).not.toHaveBeenCalled();
    expect(await filesLeft()).toEqual([null, 'accounting/at-limit.csv', 'accounting/recent.csv']);
  });

  it('uses the days it is given', async () => {
    await addExport('2026-12-01', 'accounting/past-limit.csv', PAST_LIMIT);
    expect(await forget(8)).toEqual({ exports: 0 });
    expect(await forget(7)).toEqual({ exports: 1 });
  });

  it('counts 0 on a second run and removes no file again', async () => {
    await addExport('2026-12-01', 'accounting/old.csv', LONG_AGO);
    await forget();
    expect(await forget()).toEqual({ exports: 0 });
    expect(remove).toHaveBeenCalledOnce();
  });

  it('counts from the current time by default', async () => {
    await addExport('2026-12-01', 'accounting/old.csv', new Date(Date.now() - 8 * DAY_MS));
    await addExport('2026-12-02', 'accounting/recent.csv', new Date(Date.now() - 6 * DAY_MS));
    expect(await forgetOldExports({ pool: db.pool, store: { remove }, days: 7 })).toEqual({ exports: 1 });
    expect(await filesLeft()).toEqual(['accounting/recent.csv']);
  });

  it('removes the file while the row is still there', async () => {
    await addExport('2026-12-01', 'accounting/old.csv', LONG_AGO);
    let filesDuringRemove: unknown[] = [];
    remove.mockImplementationOnce(async () => {
      filesDuringRemove = await filesLeft();
    });
    await forget();
    expect(filesDuringRemove).toEqual(['accounting/old.csv']);
  });

  it('keeps the row and throws when the file cannot be removed, and the next run cleans it', async () => {
    await addExport('2026-12-01', 'accounting/old.csv', LONG_AGO);
    remove.mockRejectedValueOnce(new Error('bucket down'));
    await expect(forget()).rejects.toThrow('bucket down');
    expect(await filesLeft()).toEqual(['accounting/old.csv']);
    expect(await forget()).toEqual({ exports: 1 });
    expect(await filesLeft()).toEqual([]);
  });

  it('never touches the invoices', async () => {
    await issueInvoice();
    await db.pool.query('UPDATE invoices SET issued_at = ?', [LONG_AGO]);
    const before = await rows('SELECT * FROM invoices');
    expect(before).toHaveLength(1);
    await addExport('2026-12-01', 'accounting/old.csv', LONG_AGO);
    await forget();
    expect(await rows('SELECT * FROM invoices')).toEqual(before);
  });

  it('writes a new file when the same target and period is asked for after the clean-up', async () => {
    await issueInvoice();
    const put = vi.fn<ObjectStore['put']>().mockResolvedValue(undefined);
    const accounting = createAccountingService({
      exporter: createFileAccountingExporter({ store: { put }, a3CompanyCode: '00001' }),
      store: fakeStore,
      now: () => LONG_AGO,
    });
    const actor = { venueId: VENUE_ID, staffId: STAFF_ID, name: 'Uxía Test', requestId: randomUUID() };
    const period: ExportInput = { target: 'csv', from: '2026-12-01', to: '2026-12-31' };
    const ask = () => withTransaction(db.pool, (tx) => accounting.export(tx, actor, period));

    const first = await ask();
    await ask();
    expect(put).toHaveBeenCalledOnce();
    expect(await forget()).toEqual({ exports: 1 });
    expect(remove).toHaveBeenCalledWith(`accounting/${first.id}.csv`);

    const again = await ask();
    expect(put).toHaveBeenCalledTimes(2);
    expect(again).toMatchObject({ status: 'sent', invoice_count: 1, total_cents: 1100 });
    expect(again.download_url).toContain(`accounting/${again.id}.csv`);
    expect(await filesLeft()).toEqual([`accounting/${again.id}.csv`]);
  });
});
