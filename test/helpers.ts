import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { createAccountingService } from '../src/application/accounting.service.js';
import { createInvoicesService } from '../src/application/invoices.service.js';
import { createZReportsService } from '../src/application/z-reports.service.js';
import { createChainService } from '../src/application/chain.service.js';
import type { RateTotal } from '../src/domain/vat.js';
import type { AccountingExporter } from '../src/ports/accounting.js';

export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'fiscal-csrf';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
export const VENUE_ID = BAR_PRAZA_VENUE_ID;
export const ISSUER_NIF = '99999999R';
export const QR_BASE = 'https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR';
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    sign: (permissions: string[], extra: Record<string, unknown> = { stf: STAFF_ID, name: 'Uxía Test' }) =>
      new SignJWT({ venue_id: VENUE_ID, role: 'staff', permissions, ...extra })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('staff')
        .setSubject('user-1')
        .setExpirationTime('10m')
        .sign(privateKey),
    signService: (scope: string, sub = 'reports') =>
      new SignJWT({ scope })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('service')
        .setSubject(sub)
        .setExpirationTime('10m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

export const clock = { at: new Date('2026-12-20T10:00:00.000Z') };

/** An accounting system that accepts everything. */
export const okAccounting: AccountingExporter = { export: () => Promise.resolve(null) };

/** A bucket whose links say what was signed. */
export const fakeStore = {
  signedGetUrl: (key: string, seconds: number) =>
    Promise.resolve(`https://files.test/${key}?expires=${String(seconds)}`),
};

/** The app under test, wired like main.ts, with a clock the tests move. */
export function testApp(identity: Identity, pool: DbPool, exporter: AccountingExporter = okAccounting): Express {
  return buildApp({
    serviceName: 'bp-fiscal',
    pool,
    logger: createLogger('silent'),
    broker,
    invoices: createInvoicesService({ issuerNif: ISSUER_NIF, qrBase: QR_BASE, now: () => clock.at }),
    zReports: createZReportsService({ now: () => clock.at }),
    accounting: createAccountingService({ exporter, store: fakeStore, now: () => clock.at }),
    chain: createChainService({ pool, issuerNif: ISSUER_NIF }),
    auth: identity.auth,
    staffCookie: '__Host-bp_s_at',
    csrfCookie: '__Host-bp_csrf',
    csrfAllowedOrigins: [ORIGIN],
  });
}

/** A request with a staff session and a valid CSRF pair. */
export function asStaff(app: Express, method: 'get' | 'post', path: string, token: string) {
  const agent = request(app);
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`);
}

/** Stores a collected order and, when paid is given, one cash payment for that amount. */
export async function seedOrder(
  pool: DbPool,
  orderId: string,
  totalCents: number,
  paidCents = totalCents,
  paidAt = '2026-12-20 10:00:00',
  vatLines: RateTotal[] | null = null,
): Promise<void> {
  await pool.query(
    "INSERT INTO fiscal_orders (order_id, total_cents, vat_lines, collected_at, business_date) VALUES (?, ?, ?, '2026-12-20 10:00:00', '2026-12-20')",
    [orderId, totalCents, vatLines === null ? null : JSON.stringify(vatLines)],
  );
  if (paidCents > 0) {
    await pool.query(
      "INSERT INTO fiscal_payments (payment_id, order_id, method, amount_cents, paid_at, business_date) VALUES (?, ?, 'cash', ?, ?, ?)",
      [`pay-${orderId}`, orderId, paidCents, paidAt, paidAt.slice(0, 10)],
    );
  }
}

export const TABLES = [
  'verifactu_submissions',
  'verifactu_records',
  'invoices',
  'fiscal_refunds',
  'fiscal_payments',
  'fiscal_orders',
  'fiscal_shifts',
  'fiscal_days',
  'z_reports',
  'accounting_exports',
  'outbox',
  'idempotency_keys',
];

/** Empties the fiscal tables and puts the counters and the chain back at the start. */
export async function resetFiscal(pool: DbPool): Promise<void> {
  for (const table of TABLES) await pool.query(`DELETE FROM ${table}`);
  await pool.query('UPDATE invoice_counters SET last_number = 0');
  await pool.query('UPDATE record_chain SET last_hash = NULL');
  clock.at = new Date('2026-12-20T10:00:00.000Z');
}
