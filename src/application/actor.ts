import { createAudit, createOutbox, type Outbox } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';

/** The staff member making a change, as read from the verified access token. */
export interface Actor {
  venueId: string;
  staffId: string;
  name: string;
  requestId: string;
}

export interface Refused {
  refused: { status: number; code: string; message: string };
}

export const refused = (status: number, code: string, message: string): Refused => ({
  refused: { status, code, message },
});

export function outboxOf(venueId: string): Outbox {
  return createOutbox({ producer: 'fiscal', venueId });
}

/** Writes the audit entry of a fiscal change on the transaction of the change. */
export async function audit(
  tx: PoolConnection,
  actor: Actor,
  change: { action: string; entity: string; entityId: string; data: Record<string, string> },
): Promise<void> {
  await createAudit(outboxOf(actor.venueId))(tx, {
    actor_kind: 'staff',
    actor_id: actor.staffId,
    action: change.action,
    entity: change.entity,
    entity_id: change.entityId,
    data: change.data,
    request_id: actor.requestId,
  });
}
