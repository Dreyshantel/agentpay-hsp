import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AiOutputError,
  AiUnavailableError,
  createOllamaChat,
  type ChatJson,
} from '../src/ai/ollama.ts';
import { PaymentAgent } from '../src/ai/payment-agent.ts';
import { seedAgents } from '../src/agents/seed.ts';
import { ActivityRepository } from '../src/db/activity.ts';
import { AgentRepository } from '../src/db/agents.ts';
import { openDatabase } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { SettingsRepository } from '../src/db/settings.ts';
import { A2AOrchestrator } from '../src/orchestrator/a2a.ts';
import { OPTION, PAYER, SELLER } from './helpers/fake-hsp.ts';

const NEWS = '0x4444444444444444444444444444444444444444';

/** A scripted stand-in for Ollama: returns canned JSON per step. Test-only. */
function scriptedChat(answers: { match?: object; terms?: object | Error }): ChatJson {
  return async ({ system, schema }) => {
    const answer = system.includes('Choose the one service') ? answers.match : answers.terms;
    if (answer instanceof Error) throw answer;
    if (!answer) throw new AiUnavailableError('no scripted answer');
    return {
      value: schema.parse(answer),
      raw: JSON.stringify(answer),
      model: 'scripted-test-model',
    };
  };
}

function setup(chat: ChatJson | undefined, options: { withOption?: boolean } = {}) {
  const db = openDatabase(':memory:');
  const agents = new AgentRepository(db);
  const payments = new PaymentRepository(db);
  const activity = new ActivityRepository(db);
  const settings = new SettingsRepository(db);
  seedAgents(agents, { researchAgent: PAYER, marketDataAgent: SELLER, newsAgent: NEWS });
  if (options.withOption !== false) settings.setPaymentOption(OPTION);
  const agent = new PaymentAgent(chat, (kind, t) =>
    activity.addDecision({
      paymentId: null,
      kind,
      model: t.model,
      input: t.input,
      output: t.output,
    }),
  );
  const delivered: string[] = [];
  const orchestrator = new A2AOrchestrator({
    agents,
    payments,
    activity,
    settings,
    paymentAgent: agent,
    sellers: {
      'market-snapshot': async (p) => {
        delivered.push(`snapshot:${p}`);
        return { ok: true, source: 'test', content: { asset: p } };
      },
    },
  });
  return { orchestrator, payments, activity, delivered };
}

const snapshotTerms = {
  amountUsd: '0.50',
  currency: 'USD',
  settlement: 'HSP',
  offerValidMinutes: 30,
  issues: [],
  summary: 'ok',
};

describe('A2A orchestrator', () => {
  it('approves a small purchase and records the whole conversation', async () => {
    const chat = scriptedChat({
      match: { serviceId: 'market-snapshot', parameter: 'BTC', reason: 'asks for BTC price' },
      terms: snapshotTerms,
    });
    const { orchestrator, activity } = setup(chat);
    const result = await orchestrator.request('research-agent', 'What is the BTC price right now?');

    expect(result.outcome).toBe('approved');
    expect(result.payment).toMatchObject({ state: 'APPROVED', amountUsd: '0.50', payTo: SELLER });
    expect(activity.messages(result.conversationId).map((m) => m.kind)).toEqual([
      'request',
      'terms',
      'status',
    ]);
    expect(
      activity
        .decisions()
        .map((d) => d.kind)
        .sort(),
    ).toEqual(['match_request', 'read_terms']);
  });

  it('sends the $1.00 news digest to human review under default policy', async () => {
    const chat = scriptedChat({
      match: { serviceId: 'news-digest', parameter: 'ETF', reason: 'news' },
      terms: { ...snapshotTerms, amountUsd: '1.00' },
    });
    const { orchestrator } = setup(chat);
    const result = await orchestrator.request('research-agent', 'Latest ETF news please');
    expect(result.outcome).toBe('needs_review');
    expect(orchestrator.approveReview(result.payment!.id).state).toBe('APPROVED');
  });

  it('rejects when the model misreads the price: the published price wins', async () => {
    const chat = scriptedChat({
      match: { serviceId: 'market-snapshot', parameter: 'BTC', reason: 'x' },
      terms: { ...snapshotTerms, amountUsd: '0.05' },
    });
    const { orchestrator } = setup(chat);
    const result = await orchestrator.request('research-agent', 'BTC market snapshot');
    expect(result.outcome).toBe('rejected');
    expect(result.summary).toMatch(/does not match the published price/);
  });

  it('falls back to clearly labelled rules when the AI is down', async () => {
    const { orchestrator, activity } = setup(undefined);
    const result = await orchestrator.request(
      'research-agent',
      'I need a crypto market snapshot for ETH',
    );
    expect(result.outcome).toBe('approved');
    expect(activity.decisions().every((d) => d.model.startsWith('rules'))).toBe(true);
  });

  it('refuses to approve without an HSP payment option selected', async () => {
    const { orchestrator } = setup(undefined, { withOption: false });
    const result = await orchestrator.request('research-agent', 'crypto market snapshot BTC');
    expect(result.outcome).toBe('rejected');
    expect(result.summary).toMatch(/No HSP payment option/);
  });

  it('flags duplicates of the same purchase', async () => {
    const chat = scriptedChat({
      match: { serviceId: 'market-snapshot', parameter: 'BTC', reason: 'x' },
      terms: snapshotTerms,
    });
    const { orchestrator } = setup(chat);
    expect((await orchestrator.request('research-agent', 'BTC snapshot')).outcome).toBe('approved');
    const second = await orchestrator.request('research-agent', 'BTC snapshot again');
    expect(second.outcome).toBe('rejected');
    expect(second.summary).toMatch(/already paid/);
  });

  it('reports when no seller offers the service', async () => {
    const chat = scriptedChat({
      match: { serviceId: null, parameter: null, reason: 'nothing fits' },
      terms: snapshotTerms,
    });
    const { orchestrator } = setup(chat);
    expect((await orchestrator.request('research-agent', 'Book me a flight')).outcome).toBe(
      'no_service',
    );
  });

  it('delivers only after settlement, once', async () => {
    const chat = scriptedChat({
      match: { serviceId: 'market-snapshot', parameter: 'BTC', reason: 'x' },
      terms: snapshotTerms,
    });
    const { orchestrator, payments, delivered } = setup(chat);
    const { payment } = await orchestrator.request('research-agent', 'BTC snapshot');
    expect((await orchestrator.deliver(payment!.id)).delivered).toBe(false);

    for (const s of [
      'ORDER_CREATED',
      'PREPARED',
      'SIGNED',
      'FINALIZED',
      'SUBMITTED',
      'SAFE',
      'SETTLED',
    ] as const) {
      payments.advance(payment!.id, s);
    }
    expect((await orchestrator.deliver(payment!.id)).delivered).toBe(true);
    expect((await orchestrator.deliver(payment!.id)).reason).toBe('Already delivered');
    expect(delivered).toEqual(['snapshot:BTC']);
  });
});

describe('createOllamaChat', () => {
  const schema = z.object({ answer: z.string() });
  const respond = (content: string, status = 200): typeof fetch =>
    (async () =>
      new Response(JSON.stringify({ message: { content } }), { status })) as typeof fetch;

  it('returns validated JSON', async () => {
    const chat = createOllamaChat({
      url: 'http://x',
      model: 'm',
      fetchFn: respond('{"answer":"yes"}'),
    });
    expect((await chat({ system: 's', user: 'u', schema })).value).toEqual({ answer: 'yes' });
  });

  it('rejects output that is not JSON or does not match the schema', async () => {
    await expect(
      createOllamaChat({ url: 'http://x', model: 'm', fetchFn: respond('hello') })({
        system: 's',
        user: 'u',
        schema,
      }),
    ).rejects.toBeInstanceOf(AiOutputError);
    await expect(
      createOllamaChat({ url: 'http://x', model: 'm', fetchFn: respond('{"answer":1}') })({
        system: 's',
        user: 'u',
        schema,
      }),
    ).rejects.toBeInstanceOf(AiOutputError);
  });

  it('reports an unreachable server as unavailable', async () => {
    const failing = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    await expect(
      createOllamaChat({ url: 'http://x', model: 'm', fetchFn: failing })({
        system: 's',
        user: 'u',
        schema,
      }),
    ).rejects.toBeInstanceOf(AiUnavailableError);
  });
});
