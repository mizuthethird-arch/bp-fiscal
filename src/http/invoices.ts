import { idempotent, type DbPool } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { z } from 'zod';
import type { Refused } from '../application/actor.js';
import type { InvoicesService } from '../application/invoices.service.js';
import type { Invoice } from '../domain/invoice.js';
import { listInvoices, readRecord } from '../infrastructure/invoices.repository.js';
import { actorOf } from './actor.js';
import { Refusal, refuse } from './body.js';
import { retryOnDeadlock } from './deadlock.js';
import type { Guards } from './guards.js';

const customer = z.strictObject({ name: z.string().trim().min(1).max(120), nif: z.string().trim().min(5).max(20) });
const issueInput = z.strictObject({ kind: z.enum(['simplified', 'full']), customer: customer.optional() });
const rectifyInput = z.strictObject({ reason: z.string().trim().min(1).max(200) });
const pageQuery = z.strictObject({
  cursor: z
    .string()
    .regex(/^[1-9][0-9]{0,17}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
const uuid = z.uuid();

type Handle = (req: Request, tx: PoolConnection, res: Response) => Promise<Invoice | Refused>;

export interface InvoiceRouteDeps {
  pool: DbPool;
  service: InvoicesService;
  guards: Guards;
}

/** Registers issuing the invoice of an order, the invoice book, corrective invoices and the Veri*factu record of an invoice. */
export function registerInvoiceRoutes(app: Express, { pool, service, guards }: InvoiceRouteDeps): void {
  const run = (scope: string, handle: Handle) =>
    retryOnDeadlock(
      idempotent(pool, scope, async (req, tx) => {
        const result = await handle(req, tx, req.res as Response);
        if ('refused' in result) throw new Refusal(result.refused.status, result.refused.code, result.refused.message);
        return { status: 200, body: result };
      }),
    );
  const answerRefusal = (res: Response, next: (error?: unknown) => void) => (error?: unknown) => {
    if (error instanceof Refusal) refuse(res, error.status, error.code, error.message);
    else next(error);
  };

  const issue = run('fiscal.issue', (req, tx, res) => {
    const body = issueInput.safeParse(req.body);
    if (!body.success)
      throw new Refusal(422, 'validation_error', 'kind is simplified or full, and customer is a name and a NIF');
    return service.issue(tx, actorOf(req, res, guards.staffCookie), String(req.params['id']), body.data);
  });
  app.post('/api/v1/orders/:id/invoice', guards.collector, guards.csrf, (req, res, next) => {
    void issue(req, res, answerRefusal(res, next));
  });

  const rectify = run('fiscal.rectify', (req, tx, res) => {
    const body = rectifyInput.safeParse(req.body);
    if (!body.success) throw new Refusal(422, 'validation_error', 'reason is 1 to 200 characters');
    return service.rectify(tx, actorOf(req, res, guards.staffCookie), String(req.params['id']), body.data);
  });
  app.post(
    '/api/v1/invoices/:id/rectify',
    guards.manager,
    guards.csrf,
    (req, res, next) => {
      if (uuid.safeParse(req.params['id']).success) next();
      else refuse(res, 404, 'not_found', 'No such invoice');
    },
    (req, res, next) => {
      void rectify(req, res, answerRefusal(res, next));
    },
  );

  app.get('/api/v1/invoices', guards.manager, async (req, res) => {
    const query = pageQuery.safeParse(req.query);
    if (!query.success) {
      refuse(res, 422, 'validation_error', 'cursor, limit (1 to 100), from and to (YYYY-MM-DD) are not valid');
      return;
    }
    const { cursor, limit, from, to } = query.data;
    res.json(
      await listInvoices(pool, {
        before: cursor === undefined ? null : Number(cursor),
        limit,
        from: from ?? null,
        to: to ?? null,
      }),
    );
  });

  app.get('/api/v1/invoices/:id/record', guards.manager, async (req, res) => {
    const record = uuid.safeParse(req.params['id']).success ? await readRecord(pool, String(req.params['id'])) : null;
    if (record === null) refuse(res, 404, 'not_found', 'No such invoice');
    else res.json(record);
  });
}
