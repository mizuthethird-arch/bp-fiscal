import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asStaff, resetFiscal, seedOrder, startIdentity, testApp, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;
let manager: string;
let verifier: string;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  identity = await startIdentity();
  manager = await identity.sign(['payments.collect', 'fiscal.manage']);
  verifier = await identity.signService('fiscal.verify', 'scheduler');
});
afterAll(async () => {
  await identity.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(() => resetFiscal(db.pool));

const verify = (token = verifier) =>
  request(testApp(identity, db.pool)).get('/internal/chain/verify').set('Authorization', `Bearer ${token}`);
const post = (path: string, body: object) =>
  asStaff(testApp(identity, db.pool), 'post', path, manager).set('Idempotency-Key', randomUUID()).send(body);

async function issueThreeAndRectify(): Promise<void> {
  for (const id of ['a', 'b']) {
    await seedOrder(db.pool, id, 1100);
    await post(`/api/v1/orders/${id}/invoice`, { kind: 'simplified' });
  }
  await seedOrder(db.pool, 'c', 2310, 2310, undefined, [
    { vat_rate_bp: 1000, total_cents: 1100 },
    { vat_rate_bp: 2100, total_cents: 1210 },
  ]);
  const last = await post('/api/v1/orders/c/invoice', { kind: 'simplified' });
  await post(`/api/v1/invoices/${String(last.body.id)}/rectify`, { reason: 'Devuelto' });
}

describe('GET /internal/chain/verify', () => {
  it('stores in every record the hash of the one before, and answers that the chain is intact', async () => {
    await issueThreeAndRectify();
    const [records] = await db.pool.query<RowDataPacket[]>(
      'SELECT r.hash, r.previous_hash FROM verifactu_records r JOIN invoices i ON i.id = r.invoice_id ORDER BY i.seq',
    );
    expect(records.map((row) => row['previous_hash'])).toEqual([
      null,
      ...records.slice(0, -1).map((row) => row['hash'] as string),
    ]);
    const res = await verify();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'fiscal', 'getInternalChainVerify');
    expect(res.body).toEqual({ valid: true, record_count: 4, broken_at: null });
  });

  it('is intact when there is no record yet', async () => {
    expect((await verify()).body).toEqual({ valid: true, record_count: 0, broken_at: null });
  });

  const second = "(SELECT id FROM invoices WHERE series = 'S' AND number = 2)";
  it.each([
    ['the total', "UPDATE invoices SET total_cents = 1 WHERE series = 'S' AND number = 2", 'S-2'],
    ['the VAT', "UPDATE invoices SET vat_cents = 1 WHERE series = 'S' AND number = 2", 'S-2'],
    ['the issue date', "UPDATE invoices SET issued_on = '2020-01-01' WHERE series = 'S' AND number = 2", 'S-2'],
    ['the number', "UPDATE invoices SET number = 9 WHERE series = 'S' AND number = 2", 'S-9'],
    ['the hash', `UPDATE verifactu_records SET hash = REPEAT('A', 64) WHERE invoice_id = ${second}`, 'S-2'],
    ['the previous hash', `UPDATE verifactu_records SET previous_hash = NULL WHERE invoice_id = ${second}`, 'S-2'],
    ['the moment', `UPDATE verifactu_records SET created_at = '2020-01-01' WHERE invoice_id = ${second}`, 'S-2'],
    ['a record that was deleted', `DELETE FROM verifactu_records WHERE invoice_id = ${second}`, 'S-2'],
    ['an invoice that was deleted', "DELETE FROM invoices WHERE series = 'S' AND number = 2", 'S-3'],
    ['a last invoice that was deleted', "DELETE FROM invoices WHERE series = 'R'", 'chain'],
  ])('finds a change of %s', async (_name, sql, brokenAt) => {
    await issueThreeAndRectify();
    await db.pool.query(sql);
    expect((await verify()).body).toMatchObject({ valid: false, broken_at: brokenAt });
  });

  it('is for a service token with fiscal.verify only', async () => {
    expect((await verify(await identity.signService('orders.total'))).status).toBe(403);
    expect((await verify('bad')).status).toBe(401);
    expect((await request(testApp(identity, db.pool)).get('/internal/chain/verify')).status).toBe(401);
    expect([401, 403]).toContain((await verify(manager)).status);
  });
});
