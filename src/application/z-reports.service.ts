import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { businessDateOf } from '../domain/dates.js';
import type { ZReport } from '../domain/reports.js';
import { lockDay, lockShift, previousShiftClose } from '../infrastructure/facts.repository.js';
import { firstPaymentDate, insertZReport, readZReport, totalsOf } from '../infrastructure/reports.repository.js';
import { audit, refused, type Actor, type Refused } from './actor.js';

export type ZReportInput = { scope: 'shift'; shift_id: string } | { scope: 'day'; business_date: string };

export interface ZReportsService {
  generate(tx: PoolConnection, actor: Actor, input: ZReportInput): Promise<ZReport | Refused>;
}

/**
 * Generates the Z report of a closed shift or business day: the invoices, VAT, payments by method and refunds of
 * that period. The shift or day row is locked first, so two requests for one period make one report, and a period
 * that already has its report gets the same report back, never a new sum.
 */
export function createZReportsService(settings: { now: () => Date }): ZReportsService {
  return {
    async generate(tx, actor, input) {
      const key = input.scope === 'shift' ? input.shift_id : input.business_date;
      const closedAt = input.scope === 'shift' ? await lockShift(tx, key) : null;
      const closed = input.scope === 'shift' ? closedAt !== null : await lockDay(tx, key);
      if (!closed) return refused(409, 'period_not_closed', 'The shift or business day is not closed yet');
      const existing = await readZReport(tx, input.scope, key);
      if (existing !== null) return existing;

      const window =
        closedAt === null
          ? ({ kind: 'date', date: key } as const)
          : ({ kind: 'time', after: await previousShiftClose(tx, closedAt), upTo: closedAt } as const);
      const totals = await totalsOf(tx, window);
      const id = randomUUID();
      await insertZReport(tx, {
        ...totals,
        id,
        scope: input.scope,
        periodKey: key,
        shiftId: input.scope === 'shift' ? key : null,
        businessDate: closedAt === null ? key : ((await firstPaymentDate(tx, window)) ?? businessDateOf(closedAt)),
        generatedAt: settings.now(),
      });
      await audit(tx, actor, {
        action: 'fiscal.z_report_generated',
        entity: 'z_report',
        entityId: id,
        data: { scope: input.scope, period: key, total_cents: String(totals.total_cents) },
      });
      return (await readZReport(tx, input.scope, key)) as ZReport;
    },
  };
}
