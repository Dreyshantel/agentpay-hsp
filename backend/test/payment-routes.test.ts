import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { HspAccessError } from '../src/hsp/client.ts';
import { HspService } from '../src/hsp/service.ts';
import { connectFake, OPTION, PAYER, SELLER, SIG } from './helpers/fake-hsp.ts';

// Fixture data only (see helpers/fake-hsp.ts). Proves the HTTP layer, not HSP.
const open: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((x) => x.close()));
});

async function setup(options: { blocked?: boolean; merchantName?: string } = {}) {
  const db = openDatabase(':memory:');
  const inFiveMinutes = new Date(Date.now() + 5 * 60_000).toISOString();
  const hsp = new HspService(async () => {
    if (options.blocked) throw new HspAccessError('HSP QA answered 403: not allowlisted');
    return (await connectFake({ quoteExpiresAt: inFiveMinutes })).client;
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    HSP_MERCHANT_NAME: options.merchantName ?? 'Test Team',
    RESEARCH_AGENT_WALLET: PAYER,
    MARKET_DATA_AGENT_WALLET: SELLER,
  });
  if (options.merchantName === '')
    delete (config as { HSP_MERCHANT_NAME?: string }).HSP_MERCHANT_NAME;
  const app = buildApp(config, { db, hsp });
  open.push(app);

  const payments = new PaymentRepository(db);
  const payment = payments.create({
    conversationId: 'conv-1',
    payerAgentId: 'research-agent',
    payeeAgentId: 'market-data-agent',
    serviceId: 'market-snapshot',
    amountUsd: '0.50',
  });
  for (const s of ['TERMS_RECEIVED', 'PROPOSED', 'APPROVED'] as const)
    payments.advance(payment.id, s);
  return { app, id: payment.id };
}

const confirmation = { payTo: SELLER, payer: PAYER, tokenTotalRaw: '500000' };

describe('payment routes', () => {
  it('runs every step over HTTP in order', async () => {
    const { app, id } = await setup();
    const post = (step: string, payload?: object) =>
      app.inject({ method: 'POST', url: `/payments/${id}/${step}`, payload: payload ?? {} });

    expect((await post('order', { option: OPTION })).statusCode).toBe(200);
    const prepared = await post('prepare', { protocol: 'eip3009' });
    expect(prepared.json()).toMatchObject(confirmation);
    expect((await post('signature', { signature: SIG, confirmation })).json()).toMatchObject({
      state: 'SIGNED',
    });
    expect((await post('finalize')).json()).toMatchObject({ state: 'FINALIZED' });
    expect((await post('submit', { confirmation })).json()).toMatchObject({ state: 'SUBMITTED' });
    await post('query');
    expect((await post('query')).json()).toMatchObject({ state: 'SAFE', recognised: true });

    const detail = await app.inject({ method: 'GET', url: `/payments/${id}` });
    expect(detail.json<{ events: unknown[] }>().events.length).toBeGreaterThan(8);
  });

  it('refuses steps out of order with 409', async () => {
    const { app, id } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: `/payments/${id}/finalize`,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'precondition_failed' });
  });

  it('rejects malformed input with 400', async () => {
    const { app, id } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: `/payments/${id}/order`,
      payload: { option: { ...OPTION, contractAddress: 'nope' } },
    });
    expect(response.statusCode).toBe(400);
  });

  it('reports a clear 503 and status when HSP blocks us', async () => {
    const { app, id } = await setup({ blocked: true });
    const response = await app.inject({
      method: 'POST',
      url: `/payments/${id}/order`,
      payload: { option: OPTION },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'hsp_not_allowlisted' });
    const status = await app.inject({ method: 'GET', url: '/hsp/status' });
    expect(status.json()).toMatchObject({ state: 'blocked' });
  });

  it('asks for the team name before any HSP call', async () => {
    const { app, id } = await setup({ merchantName: '' });
    const response = await app.inject({
      method: 'POST',
      url: `/payments/${id}/order`,
      payload: { option: OPTION },
    });
    expect(response.json()).toMatchObject({ error: 'merchant_name_not_set' });
  });
});
