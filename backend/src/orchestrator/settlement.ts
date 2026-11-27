import type { LedgerWriter } from '../chain/ledger.ts';
import type { NetworkInfo } from '../chain/networks.ts';
import { verifySettlement, type ReceiptSource } from '../chain/verify.ts';
import type { Payment, PaymentRepository } from '../db/payments.ts';

export type SettlementOutcome =
  | { status: 'settled'; ledgerTxHash: string | null; alreadyRecorded: boolean }
  | { status: 'waiting'; reason: string }
  | { status: 'not_ready'; reason: string };

/**
 * Final step after HSP reports payment-safe or payment-finalized:
 *   1. verify the transfer on-chain ourselves,
 *   2. record a receipt in SettlementLedger on HSK Chain,
 *   3. move the payment to SETTLED (which lets the seller deliver).
 * If verification or the ledger write cannot complete yet, the payment stays where it is
 * with the reason stored, and the poller tries again later.
 */
export class SettlementService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly receipts: (chainId: number) => ReceiptSource | undefined,
    private readonly networks: Map<number, NetworkInfo>,
    private readonly ledger: LedgerWriter | undefined,
    private readonly agentWallet: (agentId: string) => string | null,
  ) {}

  async settle(paymentId: string): Promise<SettlementOutcome> {
    const payment = this.payments.get(paymentId);
    if (!payment) return { status: 'not_ready', reason: 'Unknown payment' };
    if (payment.state !== 'SAFE' && payment.state !== 'CONFIRMED') {
      return { status: 'not_ready', reason: `Payment is ${payment.state}, not SAFE or CONFIRMED` };
    }
    const missing = this.missingFields(payment);
    if (missing) return this.wait(payment, missing);

    const chainId = payment.tokenChainId!;
    const source = this.receipts(chainId);
    if (!source || !this.networks.has(chainId)) {
      return this.wait(payment, `Cannot verify: no RPC configured for chain ${chainId}`);
    }

    const payer = this.agentWallet(payment.payerAgentId)!;
    const check = await verifySettlement(source, {
      txHash: payment.txHash!,
      token: payment.tokenAddress!,
      payer,
      payee: payment.payTo!,
      amountRaw: payment.tokenTotalRaw!,
    });
    if (!check.verified) return this.wait(payment, `On-chain check: ${check.reasons.join('; ')}`);

    if (!this.ledger)
      return this.wait(
        payment,
        'Verified on-chain, but the ledger is not configured (LEDGER_PRIVATE_KEY / deployment)',
      );

    const recorded = await this.ledger.record({
      paymentRequestId: payment.hspPaymentRequestId!,
      cartHash: payment.cartHash!,
      payerAgentId: payment.payerAgentId,
      payeeAgentId: payment.payeeAgentId,
      payer,
      payee: payment.payTo!,
      token: payment.tokenAddress!,
      amountRaw: payment.tokenTotalRaw!,
      settlementChainId: chainId,
      settlementTxHash: payment.txHash!,
    });

    this.payments.advance(
      paymentId,
      'SETTLED',
      { ledgerTxHash: recorded.txHash ?? payment.ledgerTxHash, error: null },
      {
        verification: check,
        ledger: { network: this.ledger.network.name, address: this.ledger.address, ...recorded },
      },
    );
    return {
      status: 'settled',
      ledgerTxHash: recorded.txHash,
      alreadyRecorded: recorded.alreadyRecorded,
    };
  }

  private missingFields(p: Payment): string | undefined {
    const needed: [unknown, string][] = [
      [p.txHash, 'settlement tx hash'],
      [p.tokenChainId, 'settlement chain'],
      [p.tokenAddress, 'token'],
      [p.payTo, 'payee'],
      [p.tokenTotalRaw, 'raw amount'],
      [p.hspPaymentRequestId, 'payment_request_id'],
      [p.cartHash, 'cart_hash'],
      [this.agentWallet(p.payerAgentId), 'payer wallet'],
    ];
    const missing = needed
      .filter(([v]) => v === null || v === undefined || v === '')
      .map(([, n]) => n);
    return missing.length ? `Missing ${missing.join(', ')}` : undefined;
  }

  private wait(payment: Payment, reason: string): SettlementOutcome {
    this.payments.patch(payment.id, { error: reason });
    return { status: 'waiting', reason };
  }
}
