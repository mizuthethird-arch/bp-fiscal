import type { Express } from 'express';
import { refuse } from './body.js';
import type { Guards } from './guards.js';

/** Registers the guarded routes of T221 that answer 404 until the Z reports and the accounting export exist. */
export function registerPendingRoutes(app: Express, guards: Guards): void {
  app.post('/api/v1/z-reports', guards.shifter, guards.csrf, (_req, res) => {
    refuse(res, 404, 'not_found', 'Z reports are not available yet');
  });
  app.post('/api/v1/accounting/exports', guards.manager, guards.csrf, (_req, res) => {
    refuse(res, 404, 'not_found', 'Accounting exports are not available yet');
  });
}
