import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  listenForShutdown,
} from '@barpraza/service-kit';
import { createHttpAccountingClient } from './adapters/accounting-http.js';
import { createSoapAeatClient } from './adapters/aeat-soap.js';
import { createAccountingService } from './application/accounting.service.js';
import { createInvoicesService } from './application/invoices.service.js';
import { createSubmitter, createSubmitWorker } from './application/submitter.js';
import { createZReportsService } from './application/z-reports.service.js';
import { buildApp } from './app.js';
import { loadFiscalConfig } from './config.js';
import { startFiscalConsumer } from './consumers/fiscal.consumer.js';
import { safeErrorMeta } from './domain/error-meta.js';

const config = loadFiscalConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const now = () => new Date();

const relay = createRelay({
  pool,
  broker,
  onError: (error) => logger.error(safeErrorMeta(error), 'outbox relay failed'),
});
relay.start();

const submitWorker = createSubmitWorker({
  submitter: createSubmitter({
    pool,
    client: createSoapAeatClient({
      url: config.AEAT_URL,
      issuerNif: config.ISSUER_NIF,
      issuerName: config.ISSUER_NAME,
    }),
    now,
  }),
  pollMs: config.SUBMIT_POLL_MS,
  onError: (error) => logger.error(safeErrorMeta(error), 'aeat submit failed'),
});
submitWorker.start();

const consumer = await startFiscalConsumer({ broker, pool, logger });

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  invoices: createInvoicesService({ issuerNif: config.ISSUER_NIF, qrBase: config.AEAT_QR_URL, now }),
  zReports: createZReportsService({ now }),
  accounting: createAccountingService({ client: createHttpAccountingClient({ url: config.ACCOUNTING_URL }), now }),
  auth: createAuth({ jwksUrl: config.JWKS_URL, issuer: config.JWT_ISSUER, staffCookie: config.STAFF_COOKIE }),
  staffCookie: config.STAFF_COOKIE,
  csrfCookie: config.CSRF_COOKIE,
  csrfAllowedOrigins: config.CSRF_ALLOWED_ORIGINS,
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});

listenForShutdown({
  server,
  pool,
  logger,
  consumers: [consumer, submitWorker, relay, { stop: () => broker.close() }],
});
