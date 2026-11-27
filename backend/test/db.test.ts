import { beforeEach, describe, expect, it } from 'vitest';
import { seedAgents } from '../src/agents/seed.ts';
import { AgentRepository } from '../src/db/agents.ts';
import { openDatabase, type Db } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { IllegalTransitionError } from '../src/orchestrator/state-machine.ts';

// Test-only addresses.
const WALLET = '0x00000000000000000000000000000000000000aa';

let db: Db;
let agents: AgentRepository;
let payments: PaymentRepository;

beforeEach(() => {
  db = openDatabase(':memory:');
  agents = new AgentRepository(db);
  payments = new PaymentRepository(db);
  seedAgents(agents, { marketDataAgent: WALLET });
});

function newPayment(amountUsd = '0.50', now = new Date('2026-11-28T10:00:00Z')) {
  return payments.create(
    {
      conversationId: 'conv-1',
      payerAgentId: 'research-agent',
      payeeAgentId: 'market-data-agent',
      serviceId: 'market-snapshot',
      amountUsd,
    },
    now,
  );
}

describe('seedAgents', () => {
  it('creates three agents and two services, using only wallets it was given', () => {
    expect(
      agents
        .list()
        .map((a) => a.id)
        .sort(),
    ).toEqual(['market-data-agent', 'news-agent', 'research-agent']);
    expect(agents.get('market-data-agent')?.walletAddress).toBe(WALLET);
    expect(agents.get('news-agent')?.walletAddress).toBeNull();
    expect(agents.servicesOf('market-data-agent').map((s) => s.priceUsd)).toEqual(['0.50']);
  });

  it('is idempotent', () => {
    seedAgents(agents);
    expect(agents.list()).toHaveLength(3);
  });

  it('rejects malformed wallet addresses', () => {
    expect(() => agents.setWallet('news-agent', '0x123')).toThrow(/Invalid wallet/);
  });
});

describe('PaymentRepository', () => {
  it('records every state change as an event', () => {
    const p = newPayment();
    payments.advance(p.id, 'TERMS_RECEIVED');
    payments.advance(p.id, 'PROPOSED');
    payments.advance(p.id, 'APPROVED', { policy: { decision: 'approve' } });
    const stored = payments.get(p.id)!;
    expect(stored.state).toBe('APPROVED');
    expect(stored.policy).toEqual({ decision: 'approve' });
    expect(payments.events(p.id).map((e) => e.toState)).toEqual([
      'REQUESTED',
      'TERMS_RECEIVED',
      'PROPOSED',
      'APPROVED',
    ]);
  });

  it('refuses illegal transitions and leaves the payment unchanged', () => {
    const p = newPayment();
    expect(() => payments.advance(p.id, 'SUBMITTED')).toThrow(IllegalTransitionError);
    expect(payments.get(p.id)!.state).toBe('REQUESTED');
    expect(payments.events(p.id)).toHaveLength(1);
  });

  it('rejects an invalid amount', () => {
    expect(() => newPayment('abc')).toThrow(/Invalid USD amount/);
  });

  it('counts only submitted-or-later payments toward today’s spend', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    const submitted = newPayment('0.50', now);
    for (const s of [
      'TERMS_RECEIVED',
      'PROPOSED',
      'APPROVED',
      'ORDER_CREATED',
      'PREPARED',
      'SIGNED',
      'FINALIZED',
      'SUBMITTED',
    ] as const) {
      payments.advance(submitted.id, s);
    }
    newPayment('1.00', now); // still REQUESTED: not spent
    expect(payments.spentTodayUsd('research-agent', now)).toBe('0.50');
  });

  it('lists recent payments for duplicate checks, excluding failed ones', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    newPayment('0.50', now);
    const failed = newPayment('0.50', now);
    payments.advance(failed.id, 'FAILED', { error: 'test' });
    expect(payments.recentByPayer('research-agent', '2026-11-28T00:00:00Z')).toHaveLength(1);
  });
});
