import { describe, expect, it } from 'vitest';
import type { Hash, Hex } from 'viem';
import { PaymentAgent } from '../src/ai/payment-agent.ts';
import { seedAgents } from '../src/agents/seed.ts';
import { agentKey } from '../src/chain/ledger.ts';
import { knownNetworks } from '../src/chain/networks.ts';
import {
  AgentRegistryService,
  agentTermsHash,
  RegistryError,
  type OnchainAgent,
  type RegistryChain,
} from '../src/chain/registry.ts';
import { ActivityRepository } from '../src/db/activity.ts';
import { AgentRepository } from '../src/db/agents.ts';
import { openDatabase } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { SettingsRepository } from '../src/db/settings.ts';
import { A2AOrchestrator } from '../src/orchestrator/a2a.ts';
import type { PolicyDecision } from '../src/policy/engine.ts';
import { OPTION, PAYER, SELLER } from './helpers/fake-hsp.ts';

const registryCheck = (policy: unknown) =>
  (policy as PolicyDecision).checks.find((c) => c.rule === 'seller_registered');

const OPERATOR = '0x9999999999999999999999999999999999999999';
const OTHER = '0x8888888888888888888888888888888888888888';
const NEWS = '0x4444444444444444444444444444444444444444';
const NETWORK = knownNetworks().get(133)!;

/** An in-memory AgentRegistry with the contract's rules. Test-only. */
function fakeChain(operator: string | null = OPERATOR) {
  const records = new Map<Hex, OnchainAgent>();
  const sent: string[] = [];
  let n = 0;
  const tx = (label: string): Hash => {
    sent.push(label);
    return `0x${(++n).toString(16).padStart(64, '0')}` as Hash;
  };
  const chain: RegistryChain = {
    operator,
    read: async (id) => records.get(id) ?? null,
    register: async (id, wallet, termsHash) => {
      if (records.has(id)) throw new Error('AgentAlreadyExists');
      records.set(id, { owner: operator!, wallet, termsHash, active: true });
      return tx('register');
    },
    updateWallet: async (id, wallet) => {
      records.get(id)!.wallet = wallet;
      return tx('updateWallet');
    },
    updateTerms: async (id, termsHash) => {
      records.get(id)!.termsHash = termsHash;
      return tx('updateTerms');
    },
    waitForSuccess: async () => {},
  };
  return { chain, records, sent };
}

function setup(operator: string | null = OPERATOR) {
  const db = openDatabase(':memory:');
  const agents = new AgentRepository(db);
  seedAgents(agents, { researchAgent: PAYER, marketDataAgent: SELLER, newsAgent: NEWS });
  const fake = fakeChain(operator);
  const registry = new AgentRegistryService(fake.chain, NETWORK, OPERATOR);
  return { db, agents, registry, ...fake };
}

describe('agentTermsHash', () => {
  const services = [
    { id: 'b', priceUsd: '1.00', terms: { x: 1, a: 2 }, active: true },
    { id: 'a', priceUsd: '0.50', terms: { a: 1 }, active: true },
  ];

  it('does not depend on service order or key order', () => {
    const reordered = [
      { id: 'a', priceUsd: '0.50', terms: { a: 1 }, active: true },
      { id: 'b', priceUsd: '1.00', terms: { a: 2, x: 1 }, active: true },
    ];
    expect(agentTermsHash(reordered)).toBe(agentTermsHash(services));
  });

  it('changes when a price changes and ignores inactive services', () => {
    const changed = services.map((s) => (s.id === 'a' ? { ...s, priceUsd: '0.60' } : s));
    expect(agentTermsHash(changed)).not.toBe(agentTermsHash(services));
    const withInactive = [...services, { id: 'c', priceUsd: '9', terms: {}, active: false }];
    expect(agentTermsHash(withInactive)).toBe(agentTermsHash(services));
  });
});

describe('AgentRegistryService', () => {
  it('registers an agent once, then reports it in sync', async () => {
    const { agents, registry, sent } = setup();
    const seller = agents.get('market-data-agent')!;
    const services = agents.servicesOf(seller.id);

    expect((await registry.status(seller, services)).issues).toEqual(['Not registered on-chain']);
    const first = await registry.sync(seller, services);
    expect(first.txHashes).toHaveLength(1);
    expect(first.status.inSync).toBe(true);

    const second = await registry.sync(seller, services);
    expect(second.txHashes).toHaveLength(0);
    expect(sent).toEqual(['register']);
  });

  it('updates only what changed', async () => {
    const { agents, registry, sent } = setup();
    let seller = agents.get('market-data-agent')!;
    await registry.sync(seller, agents.servicesOf(seller.id));
    seller = agents.setWallet(seller.id, OTHER);

    const status = await registry.status(seller, agents.servicesOf(seller.id));
    expect(status.inSync).toBe(false);
    expect(status.issues[0]).toMatch(/On-chain wallet/);

    await registry.sync(seller, agents.servicesOf(seller.id));
    expect(sent).toEqual(['register', 'updateWallet']);
  });

  it('refuses to write without a key or a wallet, and for agents another key owns', async () => {
    const readOnly = setup(null);
    const seller = readOnly.agents.get('market-data-agent')!;
    await expect(
      readOnly.registry.sync(seller, readOnly.agents.servicesOf(seller.id)),
    ).rejects.toThrow(RegistryError);

    const { agents, registry, records } = setup();
    records.set(agentKey('market-data-agent'), {
      owner: OTHER,
      wallet: SELLER,
      termsHash: '0x00',
      active: true,
    });
    await expect(
      registry.sync(agents.get('market-data-agent')!, agents.servicesOf('market-data-agent')),
    ).rejects.toThrow(/registered by/);
  });

  it('checks a seller: verified, unregistered, wallet or terms mismatch, unreachable', async () => {
    const { agents, registry, records } = setup();
    const seller = agents.get('market-data-agent')!;
    const services = agents.servicesOf(seller.id);

    expect((await registry.checkSeller(seller, services, SELLER)).outcome).toBe('unregistered');
    await registry.sync(seller, services);
    expect((await registry.checkSeller(seller, services, SELLER)).outcome).toBe('verified');
    expect((await registry.checkSeller(seller, services, OTHER)).outcome).toBe('mismatch');

    records.get(agentKey(seller.id))!.termsHash = '0xdead';
    const terms = await registry.checkSeller(seller, services, SELLER);
    expect(terms).toMatchObject({ outcome: 'mismatch' });
    expect(terms.reason).toMatch(/terms/);

    const broken = new AgentRegistryService(
      { ...fakeChain().chain, read: async () => Promise.reject(new Error('rpc down')) },
      NETWORK,
      OPERATOR,
    );
    expect((await broken.checkSeller(seller, services, SELLER)).outcome).toBe('unavailable');
  });
});

describe('A2A with the on-chain seller check', () => {
  async function run(prepare: (ctx: ReturnType<typeof setup>) => Promise<void>) {
    const ctx = setup();
    const settings = new SettingsRepository(ctx.db);
    settings.setPaymentOption(OPTION);
    await prepare(ctx);
    const orchestrator = new A2AOrchestrator({
      agents: ctx.agents,
      payments: new PaymentRepository(ctx.db),
      activity: new ActivityRepository(ctx.db),
      settings,
      paymentAgent: new PaymentAgent(undefined, () => {}),
      sellers: {},
      registry: ctx.registry,
    });
    return orchestrator.request('research-agent', 'What is the BTC price right now?');
  }

  const registerSeller = async ({ agents, registry }: ReturnType<typeof setup>) => {
    await registry.sync(agents.get('market-data-agent')!, agents.servicesOf('market-data-agent'));
  };

  it('approves when the seller matches its on-chain record', async () => {
    const outcome = await run(registerSeller);
    expect(outcome.outcome).toBe('approved');
    expect(registryCheck(outcome.payment!.policy)?.passed).toBe(true);
  });

  it('asks for review when the seller is not registered', async () => {
    const outcome = await run(async () => {});
    expect(outcome.outcome).toBe('needs_review');
    expect(outcome.summary).toMatch(/not registered/);
  });

  it('rejects when the seller quotes a wallet other than its registered one', async () => {
    const outcome = await run(async (ctx) => {
      await registerSeller(ctx);
      ctx.agents.setWallet('market-data-agent', OTHER);
    });
    expect(outcome.outcome).toBe('rejected');
    expect(registryCheck(outcome.payment!.policy)?.reason).toMatch(/registered wallet/);
  });

  it('rejects when the published terms changed after registration', async () => {
    const outcome = await run(async (ctx) => {
      await registerSeller(ctx);
      ctx.db
        .prepare(
          `UPDATE services SET terms = json_set(terms, '$.refund', 'partial') WHERE id = 'market-snapshot'`,
        )
        .run();
    });
    expect(outcome.outcome).toBe('rejected');
    expect(registryCheck(outcome.payment!.policy)?.reason).toMatch(/terms hash/);
  });
});
