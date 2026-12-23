import type { createAuth } from '@barpraza/service-kit';
import type { RequestHandler } from 'express';
import { requireCsrf } from './csrf.js';

export interface GuardDeps {
  auth: Pick<ReturnType<typeof createAuth>, 'requireStaff' | 'requireService'>;
  staffCookie: string;
  csrfCookie: string;
  csrfAllowedOrigins: readonly string[];
}

export interface Guards {
  /** A staff session with payments.collect, which issues the invoice of an order. */
  collector: RequestHandler;
  /** A staff session with fiscal.manage: the invoice book, corrective invoices and accounting exports. */
  manager: RequestHandler;
  /** A staff session with shifts.manage, which generates the Z reports. */
  shifter: RequestHandler;
  /** A service token with fiscal.verify, which checks the record chain. */
  verifier: RequestHandler;
  csrf: RequestHandler;
  staffCookie: string;
}

/** The guards of the fiscal routes. Answers are never cached. */
export function createGuards(deps: GuardDeps): Guards {
  const noStore =
    (guard: RequestHandler): RequestHandler =>
    (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      return guard(req, res, next);
    };
  return {
    collector: noStore(deps.auth.requireStaff('payments.collect')),
    manager: noStore(deps.auth.requireStaff('fiscal.manage')),
    shifter: noStore(deps.auth.requireStaff('shifts.manage')),
    verifier: noStore(deps.auth.requireService('fiscal.verify')),
    csrf: requireCsrf({ allowedOrigins: deps.csrfAllowedOrigins, cookieName: deps.csrfCookie }),
    staffCookie: deps.staffCookie,
  };
}
