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
  S3_ENDPOINT: 'http://seaweedfs:8333',
  S3_PUBLIC_ENDPOINT: 'http://127.0.0.1:8333',
  S3_ACCESS_KEY: 'bp-fiscal',
  S3_SECRET_KEY: 'secret',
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
      PROVIDER_ACCOUNTING: 'file',
      A3_COMPANY_CODE: '00001',
      S3_BUCKET: 'bp-exports',
      STAFF_COOKIE: '__Host-bp_s_at',
      CSRF_COOKIE: '__Host-bp_csrf',
    });
  });

  it.each([
    'AEAT_URL',
    'ACCOUNTING_URL',
    'S3_ENDPOINT',
    'S3_ACCESS_KEY',
    'JWKS_URL',
    'JWT_ISSUER',
    'CSRF_ALLOWED_ORIGINS',
  ])('refuses a missing %s', (name) => {
    expect(() => loadFiscalConfig({ ...base, [name]: '' })).toThrow();
  });

  it('refuses an unknown accounting provider and an A3 company code that is not 5 digits', () => {
    expect(() => loadFiscalConfig({ ...base, PROVIDER_ACCOUNTING: 'sage' })).toThrow();
    expect(() => loadFiscalConfig({ ...base, A3_COMPANY_CODE: '1' })).toThrow();
  });

  it('refuses a poll that is not a positive number', () => {
    expect(() => loadFiscalConfig({ ...base, SUBMIT_POLL_MS: '0' })).toThrow();
  });

  it('keeps the clean-up off by default, with 7 days', () => {
    const config = loadFiscalConfig(base);
    expect(config.RETENTION).toBe('off');
    expect(config.EXPORT_RETENTION_DAYS).toBe(7);
  });

  it('reads the clean-up settings', () => {
    const config = loadFiscalConfig({ ...base, RETENTION: 'on', EXPORT_RETENTION_DAYS: '1' });
    expect(config.RETENTION).toBe('on');
    expect(config.EXPORT_RETENTION_DAYS).toBe(1);
  });

  it.each(['true', 'ON', 'yes'])('refuses %s as the clean-up switch', (value) => {
    expect(() => loadFiscalConfig({ ...base, RETENTION: value })).toThrow();
  });

  it.each(['0', '-1', '1.5', 'week'])('refuses %s as the days of the clean-up', (value) => {
    expect(() => loadFiscalConfig({ ...base, EXPORT_RETENTION_DAYS: value })).toThrow();
  });
});
