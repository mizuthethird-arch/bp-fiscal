import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { businessDateOf, calendarDateOf } from '../domain/dates.js';
import { AEAT_TYPE, SERIES, type Invoice, type InvoiceKind } from '../domain/invoice.js';
import { qrUrl, recordHash } from '../domain/record-hash.js';
import { negateVatLines, vatLinesOf, type VatLine } from '../domain/vat.js';
import { readOrderFacts } from '../infrastructure/facts.repository.js';
import {
  insertInvoice,
  insertRecord,
  lockChain,
  lockInvoice,
  nextNumber,
  readInvoice,
  readOrderInvoice,
  readRectification,
  setChainHash,
} from '../infrastructure/invoices.repository.js';
import { audit, outboxOf, refused, type Actor, type Refused } from './actor.js';

export interface IssueInput {
  kind: 'simplified' | 'full';
  customer?: { name: string; nif: string } | undefined;
}

export interface InvoicesService {
  issue(tx: PoolConnection, actor: Actor, orderId: string, input: IssueInput): Promise<Invoice | Refused>;
  rectify(tx: PoolConnection, actor: Actor, invoiceId: string, input: { reason: string }): Promise<Invoice | Refused>;
}

export interface InvoicesSettings {
  issuerNif: string;
  qrBase: string;
  now: () => Date;
}

interface Draft {
  actor: Actor;
  orderId: string;
  kind: InvoiceKind;
  totalCents: number;
  vatLines: VatLine[];
  customer: { name: string; nif: string } | null;
  rectifiesId: string | null;
  reason: string | null;
}

/**
 * Issues the invoices of the bar. Every invoice gets the next number of its series and a Veri*factu record that
 * is chained to the previous one by its SHA-256 hash. The counter and the chain are locked while the invoice is
 * written, so numbers have no gaps and the chain has no fork, and fiscal.record_created leaves through the outbox.
 */
export function createInvoicesService(settings: InvoicesSettings): InvoicesService {
  async function write(tx: PoolConnection, draft: Draft): Promise<Invoice> {
    const issuedAt = settings.now();
    const date = calendarDateOf(issuedAt);
    const previous = await lockChain(tx);
    const series = SERIES[draft.kind];
    const number = await nextNumber(tx, series);
    const vatCents = draft.vatLines.reduce((sum, line) => sum + line.vat_cents, 0);
    const hash = recordHash({
      issuerNif: settings.issuerNif,
      series,
      number,
      date,
      type: AEAT_TYPE[draft.kind],
      vatCents,
      totalCents: draft.totalCents,
      previousHash: previous,
      generatedAt: issuedAt.toISOString(),
    });
    const id = randomUUID();
    await insertInvoice(tx, {
      id,
      orderId: draft.orderId,
      series,
      number,
      kind: draft.kind,
      rectifiesId: draft.rectifiesId,
      issuedAt,
      issuedOn: date,
      businessDate: businessDateOf(issuedAt),
      baseCents: draft.totalCents - vatCents,
      vatCents,
      totalCents: draft.totalCents,
      vatLines: draft.vatLines,
      customer: draft.customer,
      reason: draft.reason,
    });
    await insertRecord(tx, {
      id: randomUUID(),
      invoiceId: id,
      hash,
      previousHash: previous,
      qrUrl: qrUrl(settings.qrBase, settings.issuerNif, series, number, date, draft.totalCents),
      createdAt: issuedAt,
    });
    await setChainHash(tx, hash);
    await outboxOf(draft.actor.venueId).enqueue(tx, 'fiscal.record_created', { invoice_id: id, series, hash });
    await audit(tx, draft.actor, {
      action: draft.kind === 'rectifying' ? 'fiscal.invoice_rectified' : 'fiscal.invoice_issued',
      entity: 'invoice',
      entityId: id,
      data: { order_id: draft.orderId, series, number: String(number), total_cents: String(draft.totalCents) },
    });
    return (await readInvoice(tx, id)) as Invoice;
  }

  return {
    async issue(tx, actor, orderId, input) {
      const order = await readOrderFacts(tx, orderId);
      if (order === null) return refused(404, 'not_found', 'No such order');
      const existing = await readOrderInvoice(tx, orderId);
      if (existing !== null) {
        if ((await readRectification(tx, existing.id)) !== null) {
          return refused(409, 'already_rectified', 'The invoice of this order was already rectified');
        }
        return existing;
      }
      if (order.paid_cents < order.total_cents) return refused(409, 'order_not_paid', 'The order is not fully paid');
      let customer: { name: string; nif: string } | null = null;
      if (input.kind === 'full') {
        if (input.customer === undefined) {
          return refused(422, 'customer_required', 'A full invoice needs the name and NIF of the customer');
        }
        customer = input.customer;
      }
      return write(tx, {
        actor,
        orderId,
        kind: input.kind,
        totalCents: order.total_cents,
        vatLines: vatLinesOf(order.total_cents, order.vat_lines),
        customer,
        rectifiesId: null,
        reason: null,
      });
    },

    async rectify(tx, actor, invoiceId, input) {
      const original = await lockInvoice(tx, invoiceId);
      if (original === null) return refused(404, 'not_found', 'No such invoice');
      if (original.kind === 'rectifying')
        return refused(409, 'rectifying_invoice', 'A corrective invoice cannot be rectified');
      if ((await readRectification(tx, original.id)) !== null) {
        return refused(409, 'already_rectified', 'This invoice was already rectified');
      }
      return write(tx, {
        actor,
        orderId: original.order_id,
        kind: 'rectifying',
        totalCents: -original.total_cents,
        vatLines: negateVatLines(original.vat_lines),
        customer: original.customer,
        rectifiesId: original.id,
        reason: input.reason,
      });
    },
  };
}
