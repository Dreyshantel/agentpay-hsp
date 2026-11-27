import type { AgentRepository, NewAgent, NewService } from '../db/agents.ts';

/**
 * The three starting agents for the demo. They are ordinary rows: more agents and
 * services can be added through the API, so the demo is not hardcoded to these.
 *
 * Wallets are NOT invented here. Each agent's wallet comes from .env (your Rabby
 * addresses) or is set later through the API; until then it stays empty and the agent
 * cannot be paid.
 */
export type SeedWallets = {
  researchAgent?: string;
  marketDataAgent?: string;
  newsAgent?: string;
};

const AGENTS: NewAgent[] = [
  {
    id: 'research-agent',
    name: 'Research Agent',
    role: 'buyer',
    description:
      'Financial research agent. Buys data from other agents to answer research questions, paying through its Payment Agent within its spending policy.',
    capabilities: ['request-services', 'pay-via-hsp', 'summarise-findings'],
  },
  {
    id: 'market-data-agent',
    name: 'Market Data Agent',
    role: 'seller',
    description:
      'Sells crypto market snapshots: price, 24h change and volume for a requested asset.',
    capabilities: ['market-snapshot', 'publish-terms', 'accept-hsp-payments'],
  },
  {
    id: 'news-agent',
    name: 'News Summary Agent',
    role: 'seller',
    description: 'Sells short digests of recent news on a requested topic.',
    capabilities: ['news-digest', 'publish-terms', 'accept-hsp-payments'],
  },
];

// Terms each seller publishes. Prices are in USD because HSP carts are priced in USD;
// the token and network are filled in from HSP's get_chain_config at payment time.
const SERVICES: NewService[] = [
  {
    id: 'market-snapshot',
    agentId: 'market-data-agent',
    name: 'Market snapshot',
    description: 'Price, 24h change and 24h volume for one crypto asset.',
    priceUsd: '0.50',
    terms: {
      price: { amount: '0.50', currency: 'USD' },
      settlement: 'HSP Agentic Payment (x402 v2)',
      offerValidMinutes: 30,
      delivery: 'JSON snapshot, delivered after the payment is verified',
      refund: 'none',
    },
  },
  {
    id: 'news-digest',
    agentId: 'news-agent',
    name: 'News digest',
    description: 'A short digest of recent headlines on one topic.',
    priceUsd: '1.00',
    terms: {
      price: { amount: '1.00', currency: 'USD' },
      settlement: 'HSP Agentic Payment (x402 v2)',
      offerValidMinutes: 30,
      delivery: 'Text digest, delivered after the payment is verified',
      refund: 'none',
    },
  },
];

/** Inserts any seed agents and services that do not exist yet. Safe to run on every start. */
export function seedAgents(repo: AgentRepository, wallets: SeedWallets = {}): void {
  const walletFor: Record<string, string | undefined> = {
    'research-agent': wallets.researchAgent,
    'market-data-agent': wallets.marketDataAgent,
    'news-agent': wallets.newsAgent,
  };
  for (const agent of AGENTS) {
    if (!repo.get(agent.id)) repo.create({ ...agent, walletAddress: walletFor[agent.id] ?? null });
  }
  for (const service of SERVICES) {
    if (!repo.getService(service.id)) repo.createService(service);
  }
}
