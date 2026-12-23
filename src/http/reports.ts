import { idempotent, type DbPool } from '@barpraza/service-kit';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { AccountingService } from '../application/accounting.service.js';
import type { ZReportsService } from '../application/z-reports.service.js';
import { ACCOUNTING_TARGETS } from '../domain/reports.js';
import { actorOf } from './actor.js';
import { Refusal, refuse } from './body.js';
import { retryOnDeadlock } from './deadlock.js';
import type { Guards } from './guards.js';

const MAX_DAYS = 366;
const zInput = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('shift'), shift_id: z.string().trim().min(1).max(64) }),
  z.strictObject({ scope: z.literal('day'), business_date: z.iso.date() }),
]);
const exportInput = z
  .strictObject({ target: z.enum(ACCOUNTING_TARGETS), from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to && (Date.parse(to) - Date.parse(from)) / 86_400_000 < MAX_DAYS);

export interface ReportRouteDeps {
  pool: DbPool;
  zReports: ZReportsService;
  accounting: AccountingService;
  guards: Guards;
}

/** Registers the Z reports of a shift or day (shifts.manage) and the accounting export of a period (fiscal.manage). */
export function registerReportRoutes(app: Express, { pool, zReports, accounting, guards }: ReportRouteDeps): void {
  const answerRefusal = (res: Response, next: (error?: unknown) => void) => (error?: unknown) => {
    if (error instanceof Refusal) refuse(res, error.status, error.code, error.message);
    else next(error);
  };

  const generate = retryOnDeadlock(
    idempotent(pool, 'fiscal.z_report', async (req, tx) => {
      const body = zInput.safeParse(req.body);
      if (!body.success) {
        throw new Refusal(
          422,
          'validation_error',
          'scope is shift with a shift_id, or day with a business_date (YYYY-MM-DD)',
        );
      }
      const result = await zReports.generate(tx, actorOf(req, req.res as Response, guards.staffCookie), body.data);
      if ('refused' in result) throw new Refusal(result.refused.status, result.refused.code, result.refused.message);
      return { status: 200, body: result };
    }),
  );
  app.post('/api/v1/z-reports', guards.shifter, guards.csrf, (req, res, next) => {
    void generate(req, res, answerRefusal(res, next));
  });

  const push = retryOnDeadlock(
    idempotent(pool, 'fiscal.accounting_export', async (req, tx) => {
      const body = exportInput.safeParse(req.body);
      if (!body.success) {
        throw new Refusal(
          422,
          'validation_error',
          `target is csv, a3, holded or quickbooks, and from and to are dates at most ${String(MAX_DAYS)} days apart`,
        );
      }
      return {
        status: 200,
        body: await accounting.export(tx, actorOf(req, req.res as Response, guards.staffCookie), body.data),
      };
    }),
  );
  app.post('/api/v1/accounting/exports', guards.manager, guards.csrf, (req, res, next) => {
    void push(req, res, answerRefusal(res, next));
  });
}
