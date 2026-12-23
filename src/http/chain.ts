import type { Express } from 'express';
import type { ChainService } from '../application/chain.service.js';
import type { Guards } from './guards.js';

/** GET /internal/chain/verify: whether the Veri*factu chain is intact, for a service token with fiscal.verify. */
export function registerChainRoutes(app: Express, { chain, guards }: { chain: ChainService; guards: Guards }): void {
  app.get('/internal/chain/verify', guards.verifier, async (_req, res) => {
    res.json(await chain.verify());
  });
}
