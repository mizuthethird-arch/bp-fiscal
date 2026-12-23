import { migrateDown, runMigrations } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase();
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

async function schema(): Promise<string[]> {
  const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
  const names = tables.map((row) => String(Object.values(row)[0])).filter((name) => name !== 'schema_migrations');
  const shows: string[] = [];
  for (const name of names.sort()) {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${name}\``);
    shows.push(String(rows[0]?.['Create Table']).replace(/ AUTO_INCREMENT=\d+/, ''));
  }
  return shows;
}

describe('migrations', () => {
  it('creates the outbox, inbox and idempotency_keys tables', async () => {
    await runMigrations(db.pool, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).toEqual(expect.arrayContaining(['outbox', 'inbox', 'idempotency_keys']));
  });

  it('gives outbox and inbox the columns that service-kit reads and writes', async () => {
    const columns = async (table: string): Promise<string[]> => {
      const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM \`${table}\``);
      return rows.map((row) => String(row['Field']));
    };
    expect(await columns('outbox')).toEqual(['id', 'type', 'payload', 'occurred_at', 'published_at', 'attempts']);
    expect(await columns('inbox')).toEqual(['message_id', 'received_at']);
  });

  it('gives idempotency_keys the columns that idempotent() reads and writes', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM idempotency_keys');
    expect(rows.map((row) => String(row['Field']))).toEqual(['key', 'scope', 'request_hash', 'response', 'expires_at']);
  });

  it('creates the fiscal tables and starts the counters and the chain at zero', async () => {
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).toEqual(
      expect.arrayContaining([
        'invoices',
        'verifactu_records',
        'invoice_counters',
        'record_chain',
        'fiscal_orders',
        'fiscal_payments',
        'fiscal_refunds',
        'fiscal_shifts',
        'fiscal_days',
      ]),
    );
    const [counters] = await db.pool.query<RowDataPacket[]>(
      'SELECT series, last_number FROM invoice_counters ORDER BY series',
    );
    expect(counters.map((row) => [row['series'], row['last_number']])).toEqual([
      ['F', 0],
      ['R', 0],
      ['S', 0],
    ]);
    const [chain] = await db.pool.query<RowDataPacket[]>('SELECT id, last_hash FROM record_chain');
    expect(chain).toHaveLength(1);
    expect(chain[0]?.['last_hash']).toBeNull();
  });

  it('refuses a repeated number in a series and a second rectification of one invoice', async () => {
    const insert = (id: string, number: number, rectifies: string | null) =>
      db.pool.query(
        "INSERT INTO invoices (id, order_id, series, number, kind, rectifies_id, issued_at, issued_on, business_date, base_cents, vat_cents, total_cents, vat_lines) VALUES (?, 'o', 'S', ?, 'simplified', ?, NOW(), CURDATE(), CURDATE(), 1, 1, 2, '[]')",
        [id, number, rectifies],
      );
    await insert('00000000-0000-4000-8000-000000000001', 1, null);
    await expect(insert('00000000-0000-4000-8000-000000000002', 1, null)).rejects.toThrow();
    await insert('00000000-0000-4000-8000-000000000003', 2, '00000000-0000-4000-8000-000000000001');
    await expect(
      insert('00000000-0000-4000-8000-000000000004', 3, '00000000-0000-4000-8000-000000000001'),
    ).rejects.toThrow();
    await db.pool.query('DELETE FROM invoices');
  });

  it('keeps the invoices and the answers of the AEAT when an older database is upgraded', async () => {
    await migrateDown(db.pool, 1, 'migrations');
    await db.pool.query(
      "INSERT INTO invoices (id, order_id, series, number, kind, issued_at, business_date, base_cents, vat_cents, total_cents) VALUES ('i1', 'o', 'S', 1, 'simplified', '2026-12-20 10:00:00', '2026-12-20', 1000, 100, 1100)",
    );
    await db.pool.query(
      "INSERT INTO verifactu_records (id, invoice_id, hash, qr_url, aeat_status, attempts, created_at) VALUES ('r1', 'i1', 'h', 'q', 'accepted', 2, '2026-12-20 10:00:00')",
    );
    await runMigrations(db.pool, 'migrations');
    const [invoices] = await db.pool.query<RowDataPacket[]>(
      'SELECT vat_lines, issued_on = business_date AS same FROM invoices',
    );
    expect(invoices[0]).toEqual({ vat_lines: [{ vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 }], same: 1 });
    const [submissions] = await db.pool.query<RowDataPacket[]>(
      'SELECT record_id, aeat_status, attempts FROM verifactu_submissions',
    );
    expect(submissions).toEqual([{ record_id: 'r1', aeat_status: 'accepted', attempts: 2 }]);
    for (const table of ['verifactu_submissions', 'verifactu_records', 'invoices']) {
      await db.pool.query(`DELETE FROM ${table}`);
    }
  });

  it('gives the same schema after up, down and up', async () => {
    const first = await schema();
    await migrateDown(db.pool, 5, 'migrations');
    expect(await schema()).toEqual([]);
    await runMigrations(db.pool, 'migrations');
    expect(await schema()).toEqual(first);
  });
});
