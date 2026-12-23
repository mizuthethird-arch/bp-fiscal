import { createAuth, createLogger, type DbPool } from '@barpraza/service-kit';
import {
  checkPermissionMatrix,
  permissionCases,
  routesMissingFromContract,
  startTestJwks,
  type TestJwks,
} from '@barpraza/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createAccountingService } from '../src/application/accounting.service.js';
import { createChainService } from '../src/application/chain.service.js';
import { createInvoicesService } from '../src/application/invoices.service.js';
import { createZReportsService } from '../src/application/z-reports.service.js';
import { broker, fakeStore, okAccounting, ORIGIN } from './helpers.js';

const pool = { query: () => Promise.resolve([[{ ok: 1 }], []]) } as unknown as DbPool;

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  app = buildApp({
    serviceName: 'bp-fiscal',
    pool,
    logger: createLogger('silent'),
    broker,
    invoices: createInvoicesService({ issuerNif: '99999999R', qrBase: 'https://aeat.test/qr', now: () => new Date() }),
    zReports: createZReportsService({ now: () => new Date() }),
    accounting: createAccountingService({ exporter: okAccounting, store: fakeStore, now: () => new Date() }),
    chain: createChainService({ pool, issuerNif: '99999999R' }),
    auth: createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer }),
    staffCookie: 'bp_staff',
    csrfCookie: 'bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });
});
afterAll(() => jwks.close());

describe('permission matrix generated from fiscal.yaml', () => {
  it('has cases for the guarded routes', () => {
    expect(permissionCases('fiscal').length).toBeGreaterThan(0);
  });

  it('refuses every caller the contract does not allow', async () => {
    expect(await checkPermissionMatrix(app, 'fiscal', jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare', () => {
    expect(routesMissingFromContract(app, 'fiscal').filter((route) => route.includes('/api/v1/'))).toEqual([]);
  });
});
