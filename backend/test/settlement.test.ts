import { describe, expect, it } from 'vitest';
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  type Hash,
  type Log,
  type TransactionReceipt,
} from 'viem';
import { seedAgents } from '../src/agents/seed.ts';
import { agentKey, cartHashBytes, LedgerWriter, type LedgerChain } from '../src/chain/ledger.ts';
import { knownNetworks } from '../src/chain/networks.ts';
import { verifySettlement, type ReceiptSource } from '../src/chain/verify.ts';
import { AgentRepository } from '../src/db/agents.ts';
import { openDatabase } from '../src/db/database.ts';
import { PaymentRepository } from '../src/db/payments.ts';
import { SettlementService } from '../src/orchestrator/settlement.ts';

// Synthetic receipts built in the test: they check our parsing, not any real chain.
const TOKEN = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const PAYER = '0x1111111111111111111111111111111111111111';
const PAYEE = '0x2222222222222222222222222222222222222222';
const TX = `0x${'a'.repeat(64)}` as Hash;

function transferLog(from: string, to: string, value: bigint, token = TOKEN): Log {
  return {
    address: token as `0x${string}`,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: 'Transfer',
      args: { from: from as `0x${string}`, to: to as `0x${string}` },
    }) as [`0x${string}`, ...`0x${string}`[]],
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    blockHash: `0x${'b'.repeat(64)}`,
    blockNumber: 123n,
    logIndex: 0,
    transactionHash: TX,
    transactionIndex: 0,
    removed: false,
  };
}

function source(logs: Log[], status: 'success' | 'reverted' = 'success'): ReceiptSource {
  return {
    getTransactionReceipt: async () =>
      ({ status, logs, blockNumber: 123n }) as unknown as TransactionReceipt,
  };
}

const expected = { txHash: TX, token: TOKEN, payer: PAYER, payee: PAYEE, amountRaw: '500000' };

describe('verifySettlement', () => {
  it('accepts a matching token transfer from payer to payee', async () => {
    const result = await verifySettlement(source([transferLog(PAYER, PAYEE, 500000n)]), expected);
    expect(result).toMatchObject({
      verified: true,
      transferredToPayeeRaw: '500000',
      blockNumber: '123',
    });
  });

  it('rejects a reverted tx, wrong recipient, wrong token or short amount', async () => {
    expect(
      (await verifySettlement(source([transferLog(PAYER, PAYEE, 500000n)], 'reverted'), expected))
        .verified,
    ).toBe(false);
    expect(
      (await verifySettlement(source([transferLog(PAYER, PAYER, 500000n)]), expected)).verified,
    ).toBe(false);
    expect(
      (await verifySettlement(source([transferLog(PAYER, PAYEE, 500000n, PAYER)]), expected))
        .verified,
    ).toBe(false);
    expect(
      (await verifySettlement(source([transferLog(PAYER, PAYEE, 1n)]), expected)).verified,
    ).toBe(false);
  });

  it('reports a missing receipt as not verified, without throwing', async () => {
    const missing: ReceiptSource = {
      getTransactionReceipt: async () => Promise.reject(new Error('not found')),
    };
    const result = await verifySettlement(missing, expected);
    expect(result.verified).toBe(false);
    expect(result.reasons[0]).toMatch(/not available/);
  });
});

describe('ledger helpers', () => {
  it('keys agents and cart hashes as bytes32', () => {
    expect(agentKey('market-data-agent')).toMatch(/^0x[0-9a-f]{64}$/);
    expect(cartHashBytes('c'.repeat(64))).toBe(`0x${'c'.repeat(64)}`);
    expect(cartHashBytes('not-hex')).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe('SettlementService', () => {
  function setup(options: { logs?: Log[]; alreadyRecorded?: boolean; ledger?: boolean } = {}) {
    const db = openDatabase(':memory:');
    const agents = new AgentRepository(db);
    const payments = new PaymentRepository(db);
    seedAgents(agents, { researchAgent: PAYER, marketDataAgent: PAYEE });
    const written: string[] = [];
    const chain: LedgerChain = {
      isRecorded: async () => options.alreadyRecorded ?? false,
      record: async (id) => {
        written.push(id);
        return `0x${'d'.repeat(64)}` as Hash;
      },
      waitForSuccess: async () => {},
    };
    const networks = knownNetworks();
    const ledger =
      options.ledger === false
        ? undefined
        : new LedgerWriter(chain, networks.get(133)!, '0x05bdc7aefa126bb61be6dacfdd7b8a31d18043b6');
    const service = new SettlementService(
      payments,
      () => source(options.logs ?? [transferLog(PAYER, PAYEE, 500000n)]),
      networks,
      ledger,
      (id) => agents.get(id)?.walletAddress ?? null,
    );

    const p = payments.create({
      conversationId: 'c',
      payerAgentId: 'research-agent',
      payeeAgentId: 'market-data-agent',
      serviceId: 'market-snapshot',
      amountUsd: '0.50',
    });
    for (const s of ['TERMS_RECEIVED', 'PROPOSED', 'APPROVED'] as const) payments.advance(p.id, s);
    payments.advance(p.id, 'ORDER_CREATED', {
      hspFlowId: 'f',
      hspPaymentRequestId: 'pr-1',
      payTo: PAYEE,
      tokenChainId: 11155111,
      tokenAddress: TOKEN,
    });
    payments.advance(p.id, 'PREPARED', { cartHash: 'c'.repeat(64), tokenTotalRaw: '500000' });
    for (const s of ['SIGNED', 'FINALIZED', 'SUBMITTED'] as const) payments.advance(p.id, s);
    payments.advance(p.id, 'SAFE', { txHash: TX });
    return { service, payments, written, id: p.id };
  }

  it('verifies, records on the ledger, and settles', async () => {
    const { service, payments, written, id } = setup();
    const outcome = await service.settle(id);
    expect(outcome).toMatchObject({ status: 'settled', alreadyRecorded: false });
    expect(written).toEqual(['pr-1']);
    expect(payments.get(id)).toMatchObject({
      state: 'SETTLED',
      ledgerTxHash: `0x${'d'.repeat(64)}`,
    });
  });

  it('does not settle when the on-chain check fails', async () => {
    const { service, payments, written, id } = setup({
      logs: [transferLog(PAYER, PAYER, 500000n)],
    });
    expect((await service.settle(id)).status).toBe('waiting');
    expect(written).toEqual([]);
    expect(payments.get(id)!.state).toBe('SAFE');
    expect(payments.get(id)!.error).toMatch(/On-chain check/);
  });

  it('waits with a clear reason when the ledger is not configured', async () => {
    const { service, payments, id } = setup({ ledger: false });
    expect(await service.settle(id)).toMatchObject({ status: 'waiting' });
    expect(payments.get(id)!.error).toMatch(/ledger is not configured/);
  });

  it('does not write twice for an already-recorded payment', async () => {
    const { service, written, id } = setup({ alreadyRecorded: true });
    expect(await service.settle(id)).toMatchObject({ status: 'settled', alreadyRecorded: true });
    expect(written).toEqual([]);
  });
});
