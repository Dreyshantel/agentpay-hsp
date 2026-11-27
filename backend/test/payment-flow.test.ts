import { describe, expect, it } from 'vitest';
import { seedAgents } from '../src/agents/seed.ts';
import { AgentRepository } from '../src/db/agents.ts';
import { openDatabase } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { buildCartContents, canonicalCartHash } from '../src/hsp/cart.ts';
import {
  ConfirmationMismatchError,
  FlowPreconditionError,
  HspResponseError,
  PaymentFlow,
  QuoteExpiredError,
} from '../src/hsp/payment-flow.ts';
import { connectFake, OPTION, PAYER, SELLER, SIG, T0 } from './helpers/fake-hsp.ts';

async function setup(behaviour: Parameters<typeof connectFake>[0] = {}) {
  const { client: hsp, calls } = await connectFake(behaviour);

  const db = openDatabase(':memory:');
  const agents = new AgentRepository(db);
  const payments = new PaymentRepository(db);
  seedAgents(agents, { researchAgent: PAYER, marketDataAgent: SELLER });

  let now = T0;
  const clock = { set: (d: Date) => (now = d) };
  const flow = new PaymentFlow(hsp, payments, agents, {
    merchantName: 'Test Team',
    now: () => now,
  });

  const payment = payments.create({
    conversationId: 'conv-1',
    payerAgentId: 'research-agent',
    payeeAgentId: 'market-data-agent',
    serviceId: 'market-snapshot',
    amountUsd: '0.50',
  });
  for (const s of ['TERMS_RECEIVED', 'PROPOSED', 'APPROVED'] as const)
    payments.advance(payment.id, s);
  return { flow, payments, calls, clock, id: payment.id };
}

const confirmation = { payTo: SELLER, payer: PAYER, tokenTotalRaw: '500000' };
const expiry = new Date('2026-11-28T12:00:00Z');

describe('cart mandate', () => {
  it('follows the documented structure and hashes canonically', () => {
    const contents = buildCartContents({
      cartId: 'cart-1',
      paymentRequestId: 'pr-1',
      merchantName: 'Test Team',
      payTo: SELLER,
      amountUsd: '0.50',
      itemLabel: 'Market snapshot',
      expiresAt: expiry,
      option: OPTION,
    });
    const method = contents.payment_request.method_data[0]!;
    expect(method.supported_methods).toBe('https://www.x402.org/');
    expect(method.data).toMatchObject({
      x402Version: 2,
      chain_id: 11155111,
      pay_to: SELLER,
      coin: 'USDC',
    });
    expect(contents.payment_request.details.total.amount).toEqual({
      currency: 'USD',
      value: '0.50',
    });
    expect(contents.cart_expiry).toBe('2026-11-28T12:00:00Z');
    // The docs' canonical-JSON example: keys sorted, compact.
    expect(
      canonicalCartHash({
        merchant_name: 'My Store',
        id: 'cart-123',
        cart_expiry: '2024-03-01T12:00:00Z',
      }),
    ).toBe(
      canonicalCartHash({
        cart_expiry: '2024-03-01T12:00:00Z',
        id: 'cart-123',
        merchant_name: 'My Store',
      }),
    );
  });
});

describe('PaymentFlow', () => {
  it('runs the full flow and passes server values back unchanged', async () => {
    const { flow, payments, calls, id } = await setup();

    await flow.createOrder(id, OPTION, 'Market snapshot', expiry);
    const request = await flow.prepare(id, 'eip3009');
    expect(request).toMatchObject({ payTo: SELLER, payer: PAYER, tokenTotalRaw: '500000' });

    flow.recordSignature(id, SIG, confirmation);
    await flow.finalize(id);
    await flow.submit(id, confirmation);
    expect((await flow.query(id)).state).toBe('SUBMITTED'); // payment-included keeps polling
    const done = await flow.query(id);
    expect(done).toMatchObject({ state: 'SAFE', attributionVerified: true, recognised: true });
    expect(payments.get(id)!.txHash).toBe(`0x${'f'.repeat(64)}`);

    const byName = (n: string) => calls.find((c) => c.name === n)!.args;
    expect(byName('create_order')).toMatchObject({ merchant_name: 'Test Team', pay_to: SELLER });
    expect(byName('create_order').cart_mandate).not.toHaveProperty('merchant_authorization');
    expect(byName('finalize_payment')).toEqual({
      signature: SIG,
      payment_payload: { payload: { signature: '' } },
      payment_mandate_contents: { fixture: true },
      cart_hash: 'c'.repeat(64),
    });
    expect(byName('submit_payment')).toEqual({ payment_mandate_json: { fixture: 'mandate' } });
    expect(byName('query_payment')).toEqual({
      flow_id: 'flow-fixture',
      expected_merchant_name: 'Test Team',
    });
  });

  it('refuses a signature when the approved amount does not match the quote', async () => {
    const { flow, id } = await setup();
    await flow.createOrder(id, OPTION, 'Market snapshot', expiry);
    await flow.prepare(id, 'eip3009');
    expect(() => flow.recordSignature(id, SIG, { ...confirmation, tokenTotalRaw: '1' })).toThrow(
      ConfirmationMismatchError,
    );
  });

  it('refuses to continue on an expired quote, then re-prepares', async () => {
    const { flow, clock, payments, id } = await setup();
    await flow.createOrder(id, OPTION, 'Market snapshot', expiry);
    await flow.prepare(id, 'eip3009');
    clock.set(new Date('2026-11-28T10:06:00Z'));
    expect(() => flow.recordSignature(id, SIG, confirmation)).toThrow(QuoteExpiredError);
    clock.set(T0);
    await flow.prepare(id, 'eip3009'); // PREPARED -> PREPARED with a fresh quote
    expect(payments.get(id)!.state).toBe('PREPARED');
  });

  it('turns Gateway error 30043 into a re-quote, not a failure', async () => {
    const { flow, payments, id } = await setup({ submitError: 'error 30043: quote expired' });
    await flow.createOrder(id, OPTION, 'Market snapshot', expiry);
    await flow.prepare(id, 'eip3009');
    flow.recordSignature(id, SIG, confirmation);
    await flow.finalize(id);
    await expect(flow.submit(id, confirmation)).rejects.toBeInstanceOf(QuoteExpiredError);
    expect(payments.get(id)!.state).toBe('FINALIZED');
    await flow.prepare(id, 'eip3009');
    expect(payments.get(id)!.state).toBe('PREPARED');
  });

  it('rejects a quote that pays someone other than the order recipient', async () => {
    const { flow, id } = await setup({ payTo: '0x3333333333333333333333333333333333333333' });
    await flow.createOrder(id, OPTION, 'Market snapshot', expiry);
    await expect(flow.prepare(id, 'eip3009')).rejects.toBeInstanceOf(HspResponseError);
  });

  it('will not create an order for a payment the policy has not approved', async () => {
    const { flow, payments } = await setup();
    const fresh = payments.create({
      conversationId: 'c2',
      payerAgentId: 'research-agent',
      payeeAgentId: 'market-data-agent',
      serviceId: 'market-snapshot',
      amountUsd: '0.50',
    });
    await expect(flow.createOrder(fresh.id, OPTION, 'x', expiry)).rejects.toBeInstanceOf(
      FlowPreconditionError,
    );
  });
});
