import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { getAddress, keccak256, toHex, zeroHash, type Address, type Hex } from 'viem';

const { viem } = await network.create();

// Shaped like real HSP values, but these are test fixtures, not a real payment.
const paymentRequestId = 'test-payment-request-0001';
const SEPOLIA_CHAIN_ID = 11155111n;
const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';

function receipt(payer: Address, payee: Address, overrides: Partial<ReceiptInput> = {}) {
  return {
    cartHash: keccak256(toHex('test-cart')),
    payerAgentId: keccak256(toHex('research-agent')),
    payeeAgentId: keccak256(toHex('market-data-agent')),
    payer,
    payee,
    token: SEPOLIA_USDC,
    amountRaw: 1_000_000n, // 1 USDC at 6 decimals
    settlementChainId: SEPOLIA_CHAIN_ID,
    settlementTxHash: keccak256(toHex('test-tx')),
    recordedAt: 0n, // ignored; the contract sets it
    ...overrides,
  };
}

type ReceiptInput = {
  cartHash: Hex;
  payerAgentId: Hex;
  payeeAgentId: Hex;
  payer: Address;
  payee: Address;
  token: Address;
  amountRaw: bigint;
  settlementChainId: bigint;
  settlementTxHash: Hex;
  recordedAt: bigint;
};

async function deploy() {
  const [owner, recorder, stranger, payer, payee] = await viem.getWalletClients();
  const ledger = await viem.deployContract('SettlementLedger', [owner!.account.address]);
  const asStranger = await viem.getContractAt('SettlementLedger', ledger.address, {
    client: { wallet: stranger! },
  });
  const asRecorder = await viem.getContractAt('SettlementLedger', ledger.address, {
    client: { wallet: recorder! },
  });
  return {
    ledger,
    asStranger,
    asRecorder,
    owner: owner!,
    recorder: recorder!,
    stranger: stranger!,
    payer: payer!.account.address,
    payee: payee!.account.address,
  };
}

describe('SettlementLedger', () => {
  it('makes the deployer a recorder', async () => {
    const { ledger, owner } = await deploy();
    assert.equal(await ledger.read.isRecorder([owner.account.address]), true);
    assert.equal(getAddress(await ledger.read.owner()), getAddress(owner.account.address));
  });

  it('records a settlement once and emits SettlementRecorded', async () => {
    const { ledger, payer, payee } = await deploy();
    const r = receipt(payer, payee);
    const key = keccak256(toHex(paymentRequestId));

    await viem.assertions.emitWithArgs(
      ledger.write.record([paymentRequestId, r]),
      ledger,
      'SettlementRecorded',
      [
        key,
        r.payerAgentId,
        r.payeeAgentId,
        paymentRequestId,
        r.cartHash,
        r.settlementChainId,
        r.settlementTxHash,
        r.amountRaw,
      ],
    );

    const stored = await ledger.read.getReceipt([paymentRequestId]);
    assert.equal(stored.settlementTxHash, r.settlementTxHash);
    assert.equal(stored.amountRaw, r.amountRaw);
    assert.ok(stored.recordedAt > 0n);
    assert.equal(await ledger.read.receiptCount(), 1n);
    assert.equal(await ledger.read.isRecorded([paymentRequestId]), true);
  });

  it('refuses to record the same HSP payment twice', async () => {
    const { ledger, payer, payee } = await deploy();
    await ledger.write.record([paymentRequestId, receipt(payer, payee)]);

    await viem.assertions.revertWithCustomErrorWithArgs(
      ledger.write.record([paymentRequestId, receipt(payer, payee)]),
      ledger,
      'AlreadyRecorded',
      [keccak256(toHex(paymentRequestId))],
    );
  });

  it('only lets authorized recorders write', async () => {
    const { ledger, asStranger, asRecorder, recorder, stranger, payer, payee } = await deploy();

    await viem.assertions.revertWithCustomErrorWithArgs(
      asStranger.write.record([paymentRequestId, receipt(payer, payee)]),
      ledger,
      'NotRecorder',
      [getAddress(stranger.account.address)],
    );

    await ledger.write.setRecorder([recorder.account.address, true]);
    await asRecorder.write.record([paymentRequestId, receipt(payer, payee)]);
    assert.equal(await ledger.read.receiptCount(), 1n);
  });

  it('rejects receipts missing a tx hash or amount', async () => {
    const { ledger, payer, payee } = await deploy();

    await viem.assertions.revertWithCustomErrorWithArgs(
      ledger.write.record(['a', receipt(payer, payee, { settlementTxHash: zeroHash })]),
      ledger,
      'InvalidReceipt',
      ['empty tx hash'],
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      ledger.write.record(['b', receipt(payer, payee, { amountRaw: 0n })]),
      ledger,
      'InvalidReceipt',
      ['zero amount'],
    );
  });

  it('only the owner can change recorders', async () => {
    const { ledger, asStranger, stranger } = await deploy();
    await viem.assertions.revertWithCustomErrorWithArgs(
      asStranger.write.setRecorder([stranger.account.address, true]),
      ledger,
      'OwnableUnauthorizedAccount',
      [getAddress(stranger.account.address)],
    );
  });
});
