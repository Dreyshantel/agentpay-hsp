import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { seedAgents } from './agents/seed.ts';
import type { Config } from './config.ts';
import { AgentRepository } from './db/agents.ts';
import { openDatabase, type Db } from './db/database.ts';
import { PaymentRepository } from './db/payments.ts';

const SERVICE_NAME = 'agentpay-hsp-backend';
const VERSION = '0.1.0';

/**
 * Builds the HTTP app without starting it, so tests can call routes
 * in-process with `app.inject()` and no open port.
 */
export function buildApp(config: Config, options: { db?: Db } = {}): FastifyInstance {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            // Never log secrets, even by accident.
            redact: ['req.headers.authorization', '*.LEDGER_PRIVATE_KEY', '*.signature'],
          },
  });

  const db = options.db ?? openDatabase(config.DATABASE_PATH);
  const agents = new AgentRepository(db);
  const payments = new PaymentRepository(db);

  seedAgents(agents, {
    researchAgent: config.RESEARCH_AGENT_WALLET,
    marketDataAgent: config.MARKET_DATA_AGENT_WALLET,
    newsAgent: config.NEWS_AGENT_WALLET,
  });

  app.addHook('onClose', async () => {
    if (!options.db) db.close();
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: VERSION,
    time: new Date().toISOString(),
    hspMerchantNameSet: Boolean(config.HSP_MERCHANT_NAME),
  }));

  app.get('/agents', async () =>
    agents.list().map((agent) => ({ ...agent, services: agents.servicesOf(agent.id) })),
  );

  app.get<{ Params: { id: string } }>('/agents/:id', async (request, reply) => {
    const agent = agents.get(request.params.id);
    if (!agent) return reply.code(404).send({ error: 'agent_not_found' });
    return { ...agent, services: agents.servicesOf(agent.id) };
  });

  const WalletBody = z.object({ walletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
  app.put<{ Params: { id: string } }>('/agents/:id/wallet', async (request, reply) => {
    const parsed = WalletBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_wallet_address' });
    if (!agents.get(request.params.id)) return reply.code(404).send({ error: 'agent_not_found' });
    return agents.setWallet(request.params.id, parsed.data.walletAddress);
  });

  app.get('/payments', async () => payments.list());

  app.get<{ Params: { id: string } }>('/payments/:id', async (request, reply) => {
    const payment = payments.get(request.params.id);
    if (!payment) return reply.code(404).send({ error: 'payment_not_found' });
    return { ...payment, events: payments.events(payment.id) };
  });

  return app;
}
