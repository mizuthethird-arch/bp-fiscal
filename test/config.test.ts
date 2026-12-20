import { describe, expect, it } from 'vitest';
import { loadFiscalConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-fiscal',
  DB_HOST: 'mysql',
  DB_NAME: 'bp_fiscal',
  DB_USER: 'bp_fiscal',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://fiscal:fiscal@rabbitmq:5672/bp',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://admin.localhost',
  ACCOUNTING_URL: 'http://wiremock:8080/accounting',
  AEAT_URL: 'http://wiremock:8080/aeat/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP',
};

describe('loadFiscalConfig', () => {
  it('reads the settings and splits the allowed origins', () => {
    const config = loadFiscalConfig(base);
    expect(config.CSRF_ALLOWED_ORIGINS).toEqual(['https://bp.localhost', 'https://admin.localhost']);
    expect(config.AEAT_URL).toBe(base.AEAT_URL);
  });

  it('has defaults for the issuer, the QR address, the cookies and the poll', () => {
    const config = loadFiscalConfig(base);
    expect(config).toMatchObject({
      ISSUER_NIF: '99999999R',
      ISSUER_NAME: 'Bar Praza',
      AEAT_QR_URL: 'https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR',
      SUBMIT_POLL_MS: 15000,
      STAFF_COOKIE: '__Host-bp_s_at',
      CSRF_COOKIE: '__Host-bp_csrf',
    });
  });

  it.each(['AEAT_URL', 'ACCOUNTING_URL', 'JWKS_URL', 'JWT_ISSUER', 'CSRF_ALLOWED_ORIGINS'])(
    'refuses a missing %s',
    (name) => {
      expect(() => loadFiscalConfig({ ...base, [name]: '' })).toThrow();
    },
  );

  it('refuses a poll that is not a positive number', () => {
    expect(() => loadFiscalConfig({ ...base, SUBMIT_POLL_MS: '0' })).toThrow();
  });
});
