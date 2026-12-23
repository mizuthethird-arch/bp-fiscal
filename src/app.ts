import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { AccountingService } from './application/accounting.service.js';
import type { ChainService } from './application/chain.service.js';
import type { InvoicesService } from './application/invoices.service.js';
import type { ZReportsService } from './application/z-reports.service.js';
import { registerChainRoutes } from './http/chain.js';
import { createGuards, type GuardDeps } from './http/guards.js';
import { registerInvoiceRoutes } from './http/invoices.js';
import { registerReportRoutes } from './http/reports.js';

export interface AppDeps extends GuardDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  invoices: InvoicesService;
  zReports: ZReportsService;
  accounting: AccountingService;
  chain: ChainService;
}

/** Builds bp-fiscal: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) plus the invoice, Z report and accounting export routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      const guards = createGuards(deps);
      registerInvoiceRoutes(app, { pool: deps.pool, service: deps.invoices, guards });
      registerReportRoutes(app, { pool: deps.pool, zReports: deps.zReports, accounting: deps.accounting, guards });
      registerChainRoutes(app, { chain: deps.chain, guards });
    },
  });
}
