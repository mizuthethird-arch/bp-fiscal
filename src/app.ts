import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { InvoicesService } from './application/invoices.service.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerInvoiceRoutes } from './http/invoices.js';
import { registerPendingRoutes } from './http/pending.js';

export interface AppDeps extends GuardDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  invoices: InvoicesService;
}

/** Builds bp-fiscal: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) plus the invoice routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      const guards = createGuards(deps);
      registerInvoiceRoutes(app, { pool: deps.pool, service: deps.invoices, guards });
      registerPendingRoutes(app, guards);
    },
  });
}
