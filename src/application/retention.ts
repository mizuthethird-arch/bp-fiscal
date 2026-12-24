import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2';
import type { ObjectStore } from '../ports/object-store.js';

export interface ExportRetention {
  pool: DbPool;
  store: Pick<ObjectStore, 'remove'>;
  days: number;
}

/** Deletes the accounting files older than the days and their export, so the same period can be exported again. */
export async function forgetOldExports(
  { pool, store, days }: ExportRetention,
  now = new Date(),
): Promise<{ exports: number }> {
  return withTransaction(pool, async (tx) => {
    const [rows] = await tx.query<RowDataPacket[]>(
      `SELECT id, file_key FROM accounting_exports
        WHERE file_key IS NOT NULL AND created_at < DATE_SUB(?, INTERVAL ? DAY) FOR UPDATE`,
      [now, days],
    );
    for (const row of rows) {
      await store.remove(String(row['file_key']));
      await tx.query('DELETE FROM accounting_exports WHERE id = ?', [row['id']]);
    }
    return { exports: rows.length };
  });
}
