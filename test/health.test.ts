import { createLogger, type Broker } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccountingService } from '../src/application/accounting.service.js';
import { createInvoicesService } from '../src/application/invoices.service.js';
import { createZReportsService } from '../src/application/z-reports.service.js';
import { buildApp } from '../src/app.js';
import { ORIGIN, startIdentity, type Identity } from './helpers.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let identity: Identity;

const brokerUp = (up: boolean): Broker =>
  ({
    channel: () => (up ? Promise.resolve({ close: () => Promise.resolve() }) : Promise.reject(new Error('down'))),
  }) as unknown as Broker;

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

const app = (up: boolean) =>
  buildApp({
    serviceName: 'bp-fiscal',
    pool: db.pool,
    logger: createLogger('silent'),
    broker: brokerUp(up),
    invoices: createInvoicesService({ issuerNif: '99999999R', qrBase: 'https://aeat.test/qr', now: () => new Date() }),
    zReports: createZReportsService({ now: () => new Date() }),
    accounting: createAccountingService({ client: { send: () => Promise.resolve() }, now: () => new Date() }),
    auth: identity.auth,
    staffCookie: '__Host-bp_s_at',
    csrfCookie: '__Host-bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });

describe('health routes', () => {
  it('answers /healthz and /readyz when MySQL and RabbitMQ are up', async () => {
    expect((await request(app(true)).get('/healthz')).status).toBe(200);
    expect((await request(app(true)).get('/readyz')).status).toBe(200);
  });

  it('answers /readyz 503 and /healthz 200 when RabbitMQ is down', async () => {
    expect((await request(app(false)).get('/healthz')).status).toBe(200);
    expect((await request(app(false)).get('/readyz')).status).toBe(503);
  });

  it('answers 404 in the error format for an unknown route', async () => {
    const res = await request(app(true)).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});
