import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';
import { AEAT_TYPE, type InvoiceKind } from '../domain/invoice.js';
import type { AeatClient } from '../ports/aeat.js';

export const MAX_ATTEMPTS = 10;

export interface Submitter {
  submitPending(): Promise<number>;
}

/**
 * Sends the pending Veri*factu records to the AEAT one at a time, oldest first, so the AEAT sees the chain in
 * order. An answer settles the record as accepted or rejected. When the AEAT cannot be reached the record
 * stays pending with the error text and one more attempt, and the rest wait for the next round.
 */
export function createSubmitter(deps: { pool: DbPool; client: AeatClient; now: () => Date }): Submitter {
  return {
    async submitPending() {
      const [rows] = await deps.pool.query<RowDataPacket[]>(
        `SELECT r.id, r.hash, r.previous_hash, r.created_at, i.series, i.number, i.kind, i.total_cents, i.vat_cents,
           DATE_FORMAT(i.business_date, '%Y-%m-%d') AS business_date
         FROM verifactu_records r JOIN invoices i ON i.id = r.invoice_id
         WHERE r.aeat_status = 'pending' AND r.attempts < ? ORDER BY i.seq ASC LIMIT 50`,
        [MAX_ATTEMPTS],
      );
      let settled = 0;
      for (const row of rows) {
        try {
          const answer = await deps.client.submit({
            series: String(row['series']),
            number: Number(row['number']),
            date: String(row['business_date']),
            type: AEAT_TYPE[row['kind'] as InvoiceKind],
            vatCents: Number(row['vat_cents']),
            totalCents: Number(row['total_cents']),
            previousHash: row['previous_hash'] === null ? null : String(row['previous_hash']),
            hash: String(row['hash']),
            generatedAt: (row['created_at'] as Date).toISOString(),
          });
          await deps.pool.query(
            'UPDATE verifactu_records SET aeat_status = ?, submitted_at = ?, aeat_message = ?, attempts = attempts + 1 WHERE id = ?',
            [answer.accepted ? 'accepted' : 'rejected', deps.now(), answer.message, row['id']],
          );
          settled += 1;
        } catch (error) {
          const text = (error instanceof Error ? error.message : String(error)).slice(0, 500);
          await deps.pool.query('UPDATE verifactu_records SET aeat_message = ?, attempts = attempts + 1 WHERE id = ?', [
            text,
            row['id'],
          ]);
          break;
        }
      }
      return settled;
    },
  };
}

export interface SubmitWorker {
  start(): void;
  stop(): Promise<void>;
}

/** Runs the submitter every pollMs. A round never starts while the previous one still runs. */
export function createSubmitWorker(deps: {
  submitter: Submitter;
  pollMs: number;
  onError: (error: unknown) => void;
}): SubmitWorker {
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<unknown> | undefined;
  return {
    start() {
      timer = setInterval(() => {
        if (running) return;
        running = deps.submitter
          .submitPending()
          .catch(deps.onError)
          .finally(() => {
            running = undefined;
          });
      }, deps.pollMs);
    },
    async stop() {
      if (timer) clearInterval(timer);
      await running;
    },
  };
}
