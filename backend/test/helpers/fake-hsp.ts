import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HspClient } from '../../src/hsp/client.ts';
import type { PaymentOption } from '../../src/hsp/cart.ts';

/*
 * Everything the fake server returns below is a TEST FIXTURE shaped after the guide's
 * illustrative examples. It exercises our plumbing; it is not HSP data and proves
 * nothing about HSP. The real check is the first live payment.
 */
export const PAYER = '0x1111111111111111111111111111111111111111';
export const SELLER = '0x2222222222222222222222222222222222222222';
export const OPTION: PaymentOption = {
  network: 'sepolia',
  chainId: 11155111,
  contractAddress: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
  coin: 'USDC',
  decimals: 6,
  protocol: 'eip3009',
};
export const T0 = new Date('2026-11-28T10:00:00Z');
export const SIG = `0x${'ab'.repeat(65)}`;

export type Calls = { name: string; args: Record<string, unknown> }[];

export function fakeHsp(
  calls: Calls,
  behaviour: {
    submitError?: string;
    payTo?: string;
    statuses?: string[];
    quoteExpiresAt?: string;
  } = {},
) {
  const server = new McpServer({ name: 'fake-hsp-for-tests', version: '0.0.0' });
  const statuses = [...(behaviour.statuses ?? ['payment-included', 'payment-safe'])];
  const reply = (name: string, data: unknown) => (args: Record<string, unknown>) => {
    calls.push({ name, args });
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(typeof data === 'function' ? data(args) : data),
        },
      ],
    };
  };
  const any = { input: z.any().optional() };

  server.registerTool(
    'get_chain_config',
    { inputSchema: {} },
    reply('get_chain_config', { fixture: true }),
  );
  server.registerTool(
    'estimate_fee',
    { inputSchema: {} },
    reply('estimate_fee', { fixture: true }),
  );
  server.registerTool(
    'get_order',
    { inputSchema: { flow_id: z.string() } },
    reply('get_order', { fixture: true }),
  );
  server.registerTool(
    'create_order',
    { inputSchema: { merchant_name: z.string(), pay_to: z.string(), cart_mandate: z.any() } },
    reply('create_order', {
      flow_id: 'flow-fixture',
      payment_request_id: 'pr-fixture',
      payment_url: 'https://example.invalid/pay',
    }),
  );
  server.registerTool(
    'prepare_payment',
    { inputSchema: { flow_id: z.string(), payer: z.string(), protocol: z.string() } },
    reply('prepare_payment', (args: Record<string, unknown>) => ({
      eip712: {
        domain: {},
        types: {},
        primaryType: 'TransferWithAuthorization',
        message: { from: args.payer, to: behaviour.payTo ?? SELLER, value: '500000' },
      },
      cart_hash: 'c'.repeat(64),
      token_total_raw: '500000',
      quote_expires_at: behaviour.quoteExpiresAt ?? '2026-11-28T10:05:00Z',
      pay_to: behaviour.payTo ?? SELLER,
      payer: args.payer,
      payment_request_id: 'pr-fixture',
      payment_payload: { payload: { signature: '' } },
      payment_mandate_contents: { fixture: true },
    })),
  );
  server.registerTool(
    'finalize_payment',
    {
      inputSchema: {
        signature: z.string(),
        payment_payload: z.any(),
        payment_mandate_contents: z.any(),
        cart_hash: z.string(),
      },
    },
    reply('finalize_payment', { payment_mandate_json: { fixture: 'mandate' } }),
  );
  server.registerTool(
    'submit_payment',
    { inputSchema: { payment_mandate_json: z.any() } },
    (args) => {
      calls.push({ name: 'submit_payment', args });
      if (behaviour.submitError)
        return { isError: true, content: [{ type: 'text', text: behaviour.submitError }] };
      return { content: [{ type: 'text', text: JSON.stringify({ status: 'payment-submitted' }) }] };
    },
  );
  server.registerTool(
    'query_payment',
    { inputSchema: { flow_id: z.string(), expected_merchant_name: z.string(), ...any } },
    reply('query_payment', () => {
      const status = statuses.shift() ?? 'payment-safe';
      return {
        attribution_verified: true,
        payment: { status, tx_signature: status === 'payment-safe' ? `0x${'f'.repeat(64)}` : '' },
      };
    }),
  );
  return server;
}

/** Connects an HspClient to a fresh fake server; returns the client and the call log. */
export async function connectFake(behaviour: Parameters<typeof fakeHsp>[1] = {}) {
  const calls: Calls = [];
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await fakeHsp(calls, behaviour).connect(serverSide);
  return { client: await HspClient.connect(clientSide), calls };
}
