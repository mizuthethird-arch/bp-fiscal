import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-fiscal on top of the common ones. */
export function loadFiscalConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1).default('11111111-1111-1111-1111-111111111111'),
      ISSUER_NIF: z.string().min(5).default('99999999R'),
      ISSUER_NAME: z.string().min(1).default('Bar Praza'),
      AEAT_URL: z.url(),
      AEAT_QR_URL: z.url().default('https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR'),
      ACCOUNTING_URL: z.url(),
      SUBMIT_POLL_MS: z.coerce.number().int().positive().default(15_000),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
