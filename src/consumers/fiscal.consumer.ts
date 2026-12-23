import { consume, type Broker, type Consumer, type DbPool, type EventEnvelope } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import type { Logger } from 'pino';
import { businessDateOf } from '../domain/dates.js';
import { safeErrorMeta } from '../domain/error-meta.js';
import { saveCollectedOrder, saveDay, savePayment, saveRefund, saveShift } from '../infrastructure/facts.repository.js';

export const FISCAL_QUEUE = 'fiscal.events';
export const FISCAL_BINDINGS = [
  'order.collected',
  'payment.succeeded',
  'payment.refunded',
  'shift.closed',
  'business_day.closed',
];

/** Stores what the fiscal books need from one event. Other events are ignored. */
export async function handleFiscalEvent(event: EventEnvelope, tx: PoolConnection): Promise<void> {
  const at = new Date(event.occurred_at);
  switch (event.type) {
    case 'order.collected':
      await saveCollectedOrder(tx, {
        orderId: event.data.order_id,
        totalCents: event.data.total_cents,
        vatLines: event.data.vat_lines ?? null,
        collectedAt: at,
        businessDate: businessDateOf(at),
      });
      return;
    case 'payment.succeeded':
      await savePayment(tx, {
        paymentId: event.data.payment_id,
        orderId: event.data.order_id,
        method: event.data.method,
        amountCents: event.data.amount_cents,
        paidAt: at,
        businessDate: businessDateOf(at),
      });
      return;
    case 'payment.refunded':
      await saveRefund(tx, {
        refundId: event.data.refund_id,
        paymentId: event.data.payment_id,
        orderId: event.data.order_id,
        method: event.data.method,
        amountCents: event.data.amount_cents,
        refundedAt: at,
        businessDate: businessDateOf(at),
      });
      return;
    case 'shift.closed':
      await saveShift(tx, {
        shiftId: event.data.shift_id,
        closedAt: at,
        expectedCashCents: event.data.expected_cash_cents,
        countedCashCents: event.data.counted_cash_cents,
      });
      return;
    case 'business_day.closed':
      await saveDay(tx, event.data.business_date, at);
      return;
    default:
      return;
  }
}

export interface FiscalConsumerOptions {
  broker: Broker;
  pool: DbPool;
  logger: Logger;
}

/** Starts the RabbitMQ consumer on fiscal.events with inbox deduplication. */
export function startFiscalConsumer(options: FiscalConsumerOptions): Promise<Consumer> {
  return consume({
    broker: options.broker,
    pool: options.pool,
    queue: FISCAL_QUEUE,
    bindings: FISCAL_BINDINGS,
    handler: handleFiscalEvent,
    onError: (error) => {
      options.logger.error(safeErrorMeta(error), 'fiscal consumer error');
    },
  });
}
