import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { RateTotal } from '../domain/vat.js';

/** Saves an order that was collected. A repeated event changes nothing. */
export async function saveCollectedOrder(
  tx: PoolConnection,
  order: {
    orderId: string;
    totalCents: number;
    vatLines: RateTotal[] | null;
    collectedAt: Date;
    businessDate: string;
  },
): Promise<void> {
  await tx.query(
    'INSERT IGNORE INTO fiscal_orders (order_id, total_cents, vat_lines, collected_at, business_date) VALUES (?, ?, ?, ?, ?)',
    [
      order.orderId,
      order.totalCents,
      order.vatLines === null ? null : JSON.stringify(order.vatLines),
      order.collectedAt,
      order.businessDate,
    ],
  );
}

/** Saves a payment that succeeded. A repeated event changes nothing. */
export async function savePayment(
  tx: PoolConnection,
  payment: {
    paymentId: string;
    orderId: string;
    method: string;
    amountCents: number;
    paidAt: Date;
    businessDate: string;
  },
): Promise<void> {
  await tx.query(
    'INSERT IGNORE INTO fiscal_payments (payment_id, order_id, method, amount_cents, paid_at, business_date) VALUES (?, ?, ?, ?, ?, ?)',
    [payment.paymentId, payment.orderId, payment.method, payment.amountCents, payment.paidAt, payment.businessDate],
  );
}

/** Saves a refund of a payment. A repeated event changes nothing. */
export async function saveRefund(
  tx: PoolConnection,
  refund: {
    refundId: string;
    paymentId: string;
    orderId: string;
    method: string;
    amountCents: number;
    refundedAt: Date;
    businessDate: string;
  },
): Promise<void> {
  await tx.query(
    'INSERT IGNORE INTO fiscal_refunds (refund_id, payment_id, order_id, method, amount_cents, refunded_at, business_date) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      refund.refundId,
      refund.paymentId,
      refund.orderId,
      refund.method,
      refund.amountCents,
      refund.refundedAt,
      refund.businessDate,
    ],
  );
}

/** Saves the closing of a shift. A repeated event changes nothing. */
export async function saveShift(
  tx: PoolConnection,
  shift: { shiftId: string; closedAt: Date; expectedCashCents: number; countedCashCents: number },
): Promise<void> {
  await tx.query(
    'INSERT IGNORE INTO fiscal_shifts (shift_id, closed_at, expected_cash_cents, counted_cash_cents) VALUES (?, ?, ?, ?)',
    [shift.shiftId, shift.closedAt, shift.expectedCashCents, shift.countedCashCents],
  );
}

/** Saves the closing of a business day. A repeated event changes nothing. */
export async function saveDay(tx: PoolConnection, businessDate: string, closedAt: Date): Promise<void> {
  await tx.query('INSERT IGNORE INTO fiscal_days (business_date, closed_at) VALUES (?, ?)', [businessDate, closedAt]);
}

export interface OrderFacts {
  total_cents: number;
  paid_cents: number;
  vat_lines: RateTotal[] | null;
}

/** What an order cost and how much of it is paid, net of refunds. Null when the order was never collected. */
export async function readOrderFacts(tx: PoolConnection, orderId: string): Promise<OrderFacts | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    `SELECT o.total_cents, o.vat_lines,
       COALESCE((SELECT SUM(amount_cents) FROM fiscal_payments WHERE order_id = o.order_id), 0)
       - COALESCE((SELECT SUM(amount_cents) FROM fiscal_refunds WHERE order_id = o.order_id), 0) AS paid_cents
     FROM fiscal_orders o WHERE o.order_id = ?`,
    [orderId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    total_cents: Number(row['total_cents']),
    paid_cents: Number(row['paid_cents']),
    vat_lines: row['vat_lines'] as RateTotal[] | null,
  };
}

/** The closing of a shift, with its row locked until the transaction ends. */
export async function lockShift(tx: PoolConnection, shiftId: string): Promise<Date | null> {
  const [rows] = await tx.query<RowDataPacket[]>('SELECT closed_at FROM fiscal_shifts WHERE shift_id = ? FOR UPDATE', [
    shiftId,
  ]);
  return rows[0] === undefined ? null : (rows[0]['closed_at'] as Date);
}

/** When the shift before this one closed: the start of the window of a shift report. Null for the first shift. */
export async function previousShiftClose(tx: PoolConnection, closedAt: Date): Promise<Date | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT MAX(closed_at) AS previous FROM fiscal_shifts WHERE closed_at < ?',
    [closedAt],
  );
  return rows[0]?.['previous'] === null ? null : (rows[0]?.['previous'] as Date);
}

/** Whether the business day is closed, with its row locked until the transaction ends. */
export async function lockDay(tx: PoolConnection, businessDate: string): Promise<boolean> {
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT business_date FROM fiscal_days WHERE business_date = ? FOR UPDATE',
    [businessDate],
  );
  return rows.length > 0;
}
