import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { createPublicClient, http, type Hex } from 'viem';
import { z } from 'zod';
import { createOllamaChat, type ChatJson } from './ai/ollama.ts';
import { createOpenAiCompatibleChat } from './ai/openai-compatible.ts';
import { PaymentAgent } from './ai/payment-agent.ts';
import { SELLER_HANDLERS, type Delivery } from './agents/sellers.ts';
import { seedAgents } from './agents/seed.ts';
import type { Config } from './config.ts';
import { AgentRepository } from './db/agents.ts';
import { openDatabase, type Db } from './db/database.ts';
import { ActivityRepository } from './db/activity.ts';
import { PaymentRepository } from './db/payments.ts';
import { SettingsRepository } from './db/settings.ts';
import {
  createLedgerWriter,
  ledgerAddressFromDeployments,
  type LedgerWriter,
} from './chain/ledger.ts';
import { knownNetworks } from './chain/networks.ts';
import {
  createAgentRegistry,
  RegistryError,
  registryAddressFromDeployments,
  type AgentRegistryService,
} from './chain/registry.ts';
import type { ReceiptSource } from './chain/verify.ts';
import { PaymentFlow } from './hsp/payment-flow.ts';
import { HspService } from './hsp/service.ts';
import { A2AOrchestrator } from './orchestrator/a2a.ts';
import { startPoller } from './orchestrator/poller.ts';
import { SettlementService } from './orchestrator/settlement.ts';
import { registerActivityRoutes } from './routes/agents-and-activity.ts';
import { registerErrorHandler } from './routes/errors.ts';
import { registerPaymentRoutes } from './routes/payments.ts';

const SERVICE_NAME = 'agentpay-hsp-backend';
const VERSION = '0.1.0';

/**
 * Builds the HTTP app without starting it, so tests can call routes
 * in-process with `app.inject()` and no open port.
 */
export function buildApp(
  config: Config,
  options: {
    db?: Db;
    hsp?: HspService;
    receipts?: (chainId: number) => ReceiptSource | undefined;
    ledger?: LedgerWriter | null;
    /** null disables the on-chain seller check. Tests leave it off unless they pass one. */
    registry?: AgentRegistryService | null;
    startPoller?: boolean;
    chat?: ChatJson | null;
    sellers?: Record<string, (parameter: string | null) => Promise<Delivery>>;
  } = {},
): FastifyInstance {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            // Never log secrets, even by accident.
            redact: [
              'req.headers.authorization',
              '*.LEDGER_PRIVATE_KEY',
              '*.AI_API_KEY',
              '*.signature',
            ],
          },
  });

  const db = options.db ?? openDatabase(config.DATABASE_PATH);
  const agents = new AgentRepository(db);
  const payments = new PaymentRepository(db);
  const activity = new ActivityRepository(db);
  const settings = new SettingsRepository(db);
  const hsp = options.hsp ?? HspService.forUrl(config.HSP_MCP_URL);
  const chat = options.chat === undefined ? buildChat(config) : (options.chat ?? undefined);
  const paymentAgent = new PaymentAgent(chat, (kind, trace) =>
    activity.addDecision({
      paymentId: null,
      kind,
      model: trace.model,
      input: trace.input,
      output: trace.output,
    }),
  );
  const networks = knownNetworks({
    sepoliaRpc: config.SEPOLIA_RPC,
    hskTestnetRpc: config.HSK_TESTNET_RPC,
    hskMainnetRpc: config.HSK_MAINNET_RPC,
  });
  const registry =
    options.registry === undefined
      ? config.NODE_ENV === 'test'
        ? undefined
        : buildRegistry(config, networks)
      : (options.registry ?? undefined);
  const orchestrator = new A2AOrchestrator({
    agents,
    payments,
    activity,
    settings,
    paymentAgent,
    sellers: options.sellers ?? SELLER_HANDLERS,
    registry,
  });
  registerErrorHandler(app);
  const receiptClients = new Map<number, ReceiptSource>();
  const receipts =
    options.receipts ??
    ((chainId: number) => {
      const network = networks.get(chainId);
      if (!network) return undefined;
      if (!receiptClients.has(chainId)) {
        receiptClients.set(chainId, createPublicClient({ transport: http(network.rpcUrl) }));
      }
      return receiptClients.get(chainId);
    });
  const ledger =
    options.ledger === undefined ? buildLedger(config, networks) : (options.ledger ?? undefined);
  const settlement = new SettlementService(
    payments,
    receipts,
    networks,
    ledger,
    (agentId) => agents.get(agentId)?.walletAddress ?? null,
  );

  seedAgents(agents, {
    researchAgent: config.RESEARCH_AGENT_WALLET,
    marketDataAgent: config.MARKET_DATA_AGENT_WALLET,
    newsAgent: config.NEWS_AGENT_WALLET,
  });

  app.addHook('onClose', async () => {
    stopPoller?.();
    await hsp.close();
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

  /** Each agent's AgentRegistry record compared with what the app publishes. */
  app.get('/registry', async (_request, reply) => {
    if (!registry) return reply.code(503).send(registryOff());
    const statuses = await Promise.all(
      agents.list().map(async (agent) => {
        try {
          return await registry.status(agent, agents.servicesOf(agent.id));
        } catch (error) {
          return {
            agentId: agent.id,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
    return {
      network: registry.network,
      address: registry.address,
      writable: registry.writable,
      operator: registry.operator,
      agents: statuses,
    };
  });

  /** Registers the agent in AgentRegistry, or updates its wallet and terms on-chain. */
  app.post<{ Params: { id: string } }>('/agents/:id/register', async (request, reply) => {
    if (!registry) return reply.code(503).send(registryOff());
    const agent = agents.get(request.params.id);
    if (!agent) return reply.code(404).send({ error: 'agent_not_found' });
    try {
      const result = await registry.sync(agent, agents.servicesOf(agent.id));
      const last = result.txHashes.at(-1);
      if (last) agents.setOnchainTx(agent.id, last);
      return { ...result, network: registry.network, address: registry.address };
    } catch (error) {
      if (error instanceof RegistryError)
        return reply.code(409).send({ error: 'registry_refused', message: error.message });
      throw error;
    }
  });

  app.get('/payments', async () => payments.list());

  app.get<{ Params: { id: string } }>('/payments/:id', async (request, reply) => {
    const payment = payments.get(request.params.id);
    if (!payment) return reply.code(404).send({ error: 'payment_not_found' });
    return { ...payment, events: payments.events(payment.id) };
  });

  registerPaymentRoutes(app, { hsp, payments, agents, merchantName: config.HSP_MERCHANT_NAME });

  registerActivityRoutes(app, { orchestrator, activity, payments, settings });

  app.post<{ Params: { id: string } }>('/payments/:id/settle', async (request) => {
    const outcome = await settlement.settle(request.params.id);
    const delivery =
      outcome.status === 'settled' ? await orchestrator.deliver(request.params.id) : null;
    return { ...outcome, delivery };
  });

  app.get('/system', async () => ({
    hsp: hsp.status(),
    merchantNameSet: Boolean(config.HSP_MERCHANT_NAME),
    ledger: ledger ? { network: ledger.network, address: ledger.address } : null,
    registry: registry
      ? { network: registry.network, address: registry.address, writable: registry.writable }
      : null,
    ai: describeAi(config, Boolean(chat)),
    paymentOption: settings.paymentOption(),
    networks: [...networks.values()],
  }));

  const stopPoller = options.startPoller
    ? startPoller({
        payments,
        hsp,
        settlement,
        onSettled: (id) => orchestrator.deliver(id),
        log: app.log,
        flow: async () =>
          config.HSP_MERCHANT_NAME
            ? new PaymentFlow(await hsp.get(), payments, agents, {
                merchantName: config.HSP_MERCHANT_NAME,
              })
            : undefined,
      })
    : undefined;

  return app;
}

/** A ledger writer when both the key and the deployed address are available, else undefined. */
function buildLedger(
  config: Config,
  networks: ReturnType<typeof knownNetworks>,
): LedgerWriter | undefined {
  if (!config.LEDGER_PRIVATE_KEY) return undefined;
  const chainId = config.LEDGER_NETWORK === 'mainnet' ? 177 : 133;
  const network = networks.get(chainId)!;
  const address =
    (config.SETTLEMENT_LEDGER_ADDRESS as `0x${string}` | undefined) ??
    ledgerAddressFromDeployments(
      resolve(process.cwd(), `../contracts/deployments/${chainId}.json`),
    );
  if (!address) return undefined;
  return createLedgerWriter({ network, privateKey: config.LEDGER_PRIVATE_KEY as Hex, address });
}

/** AgentRegistry on LEDGER_NETWORK: read-only without a key, writable with LEDGER_PRIVATE_KEY. */
function buildRegistry(
  config: Config,
  networks: ReturnType<typeof knownNetworks>,
): AgentRegistryService | undefined {
  const chainId = config.LEDGER_NETWORK === 'mainnet' ? 177 : 133;
  const network = networks.get(chainId)!;
  const address =
    (config.AGENT_REGISTRY_ADDRESS as `0x${string}` | undefined) ??
    registryAddressFromDeployments(
      resolve(process.cwd(), `../contracts/deployments/${chainId}.json`),
    );
  if (!address) return undefined;
  return createAgentRegistry({
    network,
    address,
    privateKey: config.LEDGER_PRIVATE_KEY as Hex | undefined,
  });
}

function registryOff() {
  return {
    error: 'registry_not_configured',
    message:
      'AgentRegistry is not deployed on this network (contracts/deployments) or not configured',
  };
}

/** The AI chat client for the configured provider, or undefined (rule-based fallback). */
function buildChat(config: Config): ChatJson | undefined {
  if (config.AI_PROVIDER === 'ollama') {
    return createOllamaChat({ url: config.OLLAMA_URL, model: config.OLLAMA_MODEL });
  }
  if (!config.AI_API_KEY) return undefined; // no key: keyword rules, clearly labelled
  return createOpenAiCompatibleChat({
    baseUrl: config.AI_BASE_URL,
    apiKey: config.AI_API_KEY,
    model: config.AI_MODEL,
  });
}

function describeAi(config: Config, enabled: boolean) {
  return config.AI_PROVIDER === 'ollama'
    ? { provider: 'ollama', model: config.OLLAMA_MODEL, enabled }
    : { provider: new URL(config.AI_BASE_URL).hostname, model: config.AI_MODEL, enabled };
}
