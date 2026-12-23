import type { DbPool } from '@barpraza/service-kit';
import { AEAT_TYPE } from '../domain/invoice.js';
import { recordHash } from '../domain/record-hash.js';
import { lockChain, readChain, type ChainRow } from '../infrastructure/invoices.repository.js';

export interface ChainCheck {
  valid: boolean;
  record_count: number;
  broken_at: string | null;
}

export interface ChainService {
  verify(): Promise<ChainCheck>;
}

/** Checks that the Veri*factu records are the ones that were written: every hash is computed again from its invoice. */
export function createChainService(deps: { pool: DbPool; issuerNif: string }): ChainService {
  const isIntact = (row: ChainRow, previousHash: string | null): boolean =>
    row.created_at !== null &&
    row.previous_hash === previousHash &&
    row.hash ===
      recordHash({
        issuerNif: deps.issuerNif,
        series: row.series,
        number: row.number,
        date: row.issued_on,
        type: AEAT_TYPE[row.kind],
        vatCents: row.vat_cents,
        totalCents: row.total_cents,
        previousHash,
        generatedAt: row.created_at.toISOString(),
      });

  return {
    async verify() {
      const conn = await deps.pool.getConnection();
      try {
        await conn.beginTransaction();
        const lastHash = await lockChain(conn);
        const rows = await readChain(conn);
        await conn.rollback();
        let previousHash: string | null = null;
        for (const row of rows) {
          if (!isIntact(row, previousHash)) {
            return { valid: false, record_count: rows.length, broken_at: `${row.series}-${String(row.number)}` };
          }
          previousHash = row.hash;
        }
        const valid = previousHash === lastHash;
        return { valid, record_count: rows.length, broken_at: valid ? null : 'chain' };
      } finally {
        conn.release();
      }
    },
  };
}
