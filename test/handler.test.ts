import type { EventEnvelope } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { describe, expect, it, vi } from 'vitest';
import { handleFiscalEvent } from '../src/consumers/fiscal.consumer.js';

describe('handleFiscalEvent', () => {
  it('writes nothing for an event type the fiscal books do not use', async () => {
    const query = vi.fn();
    const event = {
      type: 'order.created',
      occurred_at: '2026-12-20T10:00:00.000Z',
      data: {},
    } as unknown as EventEnvelope;
    await handleFiscalEvent(event, { query } as unknown as PoolConnection);
    expect(query).not.toHaveBeenCalled();
  });
});
