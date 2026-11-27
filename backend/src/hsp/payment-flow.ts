import type { AgentRepository } from '../db/agents.ts';
import type { Payment, PaymentRepository } from '../db/payments.ts';
import {
  canTransition,
  stateForHspStatus,
  type PaymentState,
} from '../orchestrator/state-machine.ts';
import { buildCartContents, type PaymentOption } from './cart.ts';
import { HspToolError, type HspClient, type HspToolResult } from './client.ts';

/**
 * Drives one payment through HSP's official flow, exactly as the Seoul guide orders it:
 *
 *   create_order -> prepare_payment -> [user approval 1 + wallet signature]
 *   -> finalize_payment -> [user approval 2] -> submit_payment -> query_payment ...
 *
 * Rules taken from the guide and enforced here:
 * - Server values (eip712, payment_payload, payment_mandate_contents, cart_hash,
 *   payment_mandate_json) are passed back unchanged. We never build the JWT or x402 JSON.
 * - Both approvals must echo the recipient, payer and token_total_raw the user was shown.
 * - An expired quote (or Gateway error 30043) means prepare again and sign again.
 * - An uncertain submission is followed by a query, never a blind resubmit or a new order.
 * - Argument names for prepare/submit/query are read from the tool's live schema.
 */

export class FlowPreconditionError extends Error {
  override name = 'FlowPreconditionError';
}
export class HspResponseError extends Error {
  override name = 'HspResponseError';
  constructor(
    message: string,
    readonly raw: unknown,
  ) {
    super(message);
  }
}
export class HspSchemaError extends Error {
  override name = 'HspSchemaError';
}
export class QuoteExpiredError extends Error {
  override name = 'QuoteExpiredError';
}
export class ConfirmationMismatchError extends Error {
  override name = 'ConfirmationMismatchError';
}

/** What the user must see and approve before signing, and again before submission. */
export type PaymentConfirmation = { payTo: string; payer: string; tokenTotalRaw: string };

export type SignatureRequest = PaymentConfirmation & {
  paymentId: string;
  /** The EIP-712 typed data to sign, exactly as HSP returned it. */
  eip712: unknown;
  quoteExpiresAt: string;
};

export type QueryOutcome = {
  state: PaymentState;
  hspStatus: string | null;
  txHash: string | null;
  attributionVerified: boolean | null;
  statusReason: string | null;
  recognised: boolean;
};

type Prepared = {
  eip712: unknown;
  cart_hash: string;
  token_total_raw: string;
  quote_expires_at: string;
  payment_payload: unknown;
  payment_mandate_contents: unknown;
  pay_to?: string;
  payer?: string;
};

const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const PENDING_TOO_LONG_MS = 10 * 60_000;
const QUOTE_EXPIRED_CODE = '30043';

export class PaymentFlow {
  constructor(
    private readonly hsp: HspClient,
    private readonly payments: PaymentRepository,
    private readonly agents: AgentRepository,
    private readonly options: { merchantName: string; now?: () => Date },
  ) {
    if (!options.merchantName.trim()) throw new Error('HSP merchant name (team name) is required');
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** Step 1: create the HSP order (Cart Mandate) for an APPROVED payment. */
  async createOrder(
    paymentId: string,
    option: PaymentOption,
    itemLabel: string,
    expiresAt: Date,
  ): Promise<Payment> {
    const payment = this.require(paymentId, ['APPROVED']);
    const payTo = this.walletOf(payment.payeeAgentId, 'seller');

    const contents = buildCartContents({
      cartId: payment.id,
      paymentRequestId: `pr-${payment.id}`,
      merchantName: this.options.merchantName,
      payTo,
      amountUsd: payment.amountUsd,
      itemLabel,
      expiresAt,
      option,
    });
    const args = {
      merchant_name: this.options.merchantName,
      pay_to: payTo,
      cart_mandate: { contents },
    };
    const result = await this.hsp.call('create_order', args);
    const data = asRecord(result);
    const flowId = requireString(data, 'flow_id', result);
    const paymentRequestId = requireString(data, 'payment_request_id', result);

    return this.payments.advance(
      paymentId,
      'ORDER_CREATED',
      {
        hspFlowId: flowId,
        hspPaymentRequestId: paymentRequestId,
        payTo,
        tokenChainId: option.chainId,
        tokenAddress: option.contractAddress,
      },
      { request: args, response: result.data, option },
      this.now(),
    );
  }

  /** Step 2: lock a quote. Also used to re-quote after expiry or error 30043. */
  async prepare(paymentId: string, protocol: PaymentOption['protocol']): Promise<SignatureRequest> {
    const payment = this.require(paymentId, ['ORDER_CREATED', 'PREPARED', 'SIGNED', 'FINALIZED']);
    const payer = this.walletOf(payment.payerAgentId, 'buyer');
    const props = this.schemaProperties('prepare_payment');

    const args: Record<string, unknown> = {
      flow_id: payment.hspFlowId,
      [pickKey(props, ['payer', 'payer_address'], 'prepare_payment')]: payer,
      [pickKey(props, ['protocol'], 'prepare_payment')]: protocol,
    };
    const result = await this.hsp.call('prepare_payment', args);
    const prepared = parsePrepared(result);

    // Cross-check what HSP wants signed against the order and the approved payer.
    if (prepared.pay_to && !sameAddress(prepared.pay_to, payment.payTo)) {
      throw new HspResponseError(
        `prepare_payment pay_to ${prepared.pay_to} differs from order ${payment.payTo}`,
        result.data,
      );
    }
    if (prepared.payer && !sameAddress(prepared.payer, payer)) {
      throw new HspResponseError(
        `prepare_payment payer ${prepared.payer} differs from ${payer}`,
        result.data,
      );
    }
    checkTypedData(prepared, payment.payTo!, payer);

    this.payments.advance(
      paymentId,
      'PREPARED',
      { cartHash: prepared.cart_hash, tokenTotalRaw: prepared.token_total_raw, error: null },
      { request: args, response: result.data },
      this.now(),
    );
    return {
      paymentId,
      eip712: prepared.eip712,
      payTo: payment.payTo!,
      payer,
      tokenTotalRaw: prepared.token_total_raw,
      quoteExpiresAt: prepared.quote_expires_at,
    };
  }

  /** Step 3 (after user approval 1): store the wallet's EIP-712 signature. */
  recordSignature(
    paymentId: string,
    signature: string,
    confirmation: PaymentConfirmation,
  ): Payment {
    const payment = this.require(paymentId, ['PREPARED']);
    const prepared = this.preparedFor(payment);
    this.checkConfirmation(payment, prepared, confirmation);
    this.checkQuote(prepared);
    if (!SIGNATURE.test(signature)) {
      throw new FlowPreconditionError('Signature must be a 65-byte hex string starting with 0x');
    }
    return this.payments.advance(paymentId, 'SIGNED', {}, { signature, confirmation }, this.now());
  }

  /** Step 4: HSP inserts the signature and builds the Payment Mandate (JWT). */
  async finalize(paymentId: string): Promise<Payment> {
    const payment = this.require(paymentId, ['SIGNED']);
    const prepared = this.preparedFor(payment);
    this.checkQuote(prepared);
    const signature = asRecord({ data: this.payments.latestEvent(paymentId, 'SIGNED')?.detail })
      .signature as string;

    const args = {
      signature,
      payment_payload: prepared.payment_payload,
      payment_mandate_contents: prepared.payment_mandate_contents,
      cart_hash: prepared.cart_hash,
    };
    const result = await this.hsp.call('finalize_payment', args);
    const data = asRecord(result);
    if (data.payment_mandate_json === undefined) {
      throw new HspResponseError('finalize_payment returned no payment_mandate_json', result.data);
    }
    return this.payments.advance(
      paymentId,
      'FINALIZED',
      {},
      { response: result.data, payment_mandate_json: data.payment_mandate_json },
      this.now(),
    );
  }

  /** Step 5 (after user approval 2): hand the Payment Mandate to HSP's Gateway. */
  async submit(paymentId: string, confirmation: PaymentConfirmation): Promise<Payment> {
    const payment = this.require(paymentId, ['FINALIZED']);
    const prepared = this.preparedFor(payment);
    this.checkConfirmation(payment, prepared, confirmation);
    this.checkQuote(prepared);

    const mandate = asRecord({
      data: this.payments.latestEvent(paymentId, 'FINALIZED')?.detail,
    }).payment_mandate_json;
    const props = this.schemaProperties('submit_payment');
    const key =
      props.length === 1 ? props[0]! : pickKey(props, ['payment_mandate_json'], 'submit_payment');

    let result: HspToolResult;
    try {
      result = await this.hsp.call('submit_payment', { [key]: mandate });
    } catch (error) {
      if (error instanceof HspToolError && error.rawText.includes(QUOTE_EXPIRED_CODE)) {
        this.payments.patch(paymentId, { error: error.rawText }, this.now());
        throw new QuoteExpiredError('Gateway returned 30043: prepare again and sign the new quote');
      }
      // Uncertain outcome: query the same payment instead of resubmitting.
      this.payments.patch(paymentId, { error: String(error) }, this.now());
      const outcome = await this.query(paymentId).catch(() => undefined);
      if (outcome?.recognised) return this.payments.get(paymentId)!;
      throw error;
    }

    const status = findStatus(asRecord(result));
    return this.payments.advance(
      paymentId,
      'SUBMITTED',
      { hspStatus: status, error: null },
      { response: result.data },
      this.now(),
    );
  }

  /** Step 6: one status check. Call every 15 s until SAFE, CONFIRMED or FAILED. */
  async query(paymentId: string): Promise<QueryOutcome> {
    const payment = this.require(paymentId, [
      'FINALIZED',
      'SUBMITTED',
      'PENDING_CONFIRMATION',
      'SAFE',
    ]);
    const props = this.schemaProperties('query_payment');
    const idKey =
      props.includes('flow_id') || props.length === 0 ? 'flow_id' : 'payment_request_id';
    const args = {
      [idKey]: idKey === 'flow_id' ? payment.hspFlowId : payment.hspPaymentRequestId,
      expected_merchant_name: this.options.merchantName,
    };
    const result = await this.hsp.call('query_payment', args);
    const data = asRecord(result);
    const record = (isRecord(data.payment) ? data.payment : data) as Record<string, unknown>;

    const status = findStatus(data);
    const txHash =
      typeof record.tx_signature === 'string' && record.tx_signature ? record.tx_signature : null;
    const statusReason = typeof record.status_reason === 'string' ? record.status_reason : null;
    const attributionVerified =
      typeof data.attribution_verified === 'boolean' ? data.attribution_verified : null;

    const submittedAt = this.payments.latestEvent(paymentId, 'SUBMITTED')?.createdAt;
    const pendingTooLong =
      submittedAt !== undefined &&
      this.now().getTime() - Date.parse(submittedAt) > PENDING_TOO_LONG_MS;
    const target = status ? stateForHspStatus(status, { pendingTooLong }) : undefined;

    const update = { hspStatus: status, txHash: txHash ?? payment.txHash, error: statusReason };
    let state = payment.state;
    if (target && target !== state && canTransition(state, target)) {
      state = this.payments.advance(
        paymentId,
        target,
        update,
        { response: result.data },
        this.now(),
      ).state;
    } else {
      this.payments.patch(paymentId, update, this.now());
    }
    return {
      state,
      hspStatus: status,
      txHash,
      attributionVerified,
      statusReason,
      recognised: target !== undefined,
    };
  }

  // ---- helpers ----

  private require(paymentId: string, allowed: PaymentState[]): Payment {
    const payment = this.payments.get(paymentId);
    if (!payment) throw new FlowPreconditionError(`Unknown payment ${paymentId}`);
    if (!allowed.includes(payment.state)) {
      throw new FlowPreconditionError(
        `Payment is ${payment.state}; expected ${allowed.join(' or ')}`,
      );
    }
    return payment;
  }

  private walletOf(agentId: string, role: 'buyer' | 'seller'): string {
    const agent = this.agents.get(agentId);
    if (!agent?.walletAddress) {
      throw new FlowPreconditionError(`${role} agent ${agentId} has no wallet address set`);
    }
    return agent.walletAddress;
  }

  private preparedFor(payment: Payment): Prepared {
    const event = this.payments.latestEvent(payment.id, 'PREPARED');
    if (!event) throw new FlowPreconditionError('No prepared quote for this payment');
    return parsePrepared({
      tool: 'prepare_payment',
      data: (event.detail as { response?: unknown }).response,
      rawText: '',
    });
  }

  private checkQuote(prepared: Prepared): void {
    if (this.now().getTime() >= Date.parse(prepared.quote_expires_at)) {
      throw new QuoteExpiredError(
        'The 5-minute quote expired: prepare again and sign the new quote',
      );
    }
  }

  private checkConfirmation(
    payment: Payment,
    prepared: Prepared,
    confirmation: PaymentConfirmation,
  ): void {
    const payer = this.walletOf(payment.payerAgentId, 'buyer');
    const ok =
      sameAddress(confirmation.payTo, payment.payTo) &&
      sameAddress(confirmation.payer, payer) &&
      confirmation.tokenTotalRaw === prepared.token_total_raw;
    if (!ok) {
      throw new ConfirmationMismatchError(
        'The approved recipient, payer or amount does not match the current quote. Show the user the new values and ask again.',
      );
    }
  }

  private schemaProperties(tool: 'prepare_payment' | 'submit_payment' | 'query_payment'): string[] {
    const schema = this.hsp.schemaOf(tool) as { properties?: Record<string, unknown> } | undefined;
    return schema?.properties ? Object.keys(schema.properties) : [];
  }
}

// ---- parsing helpers (no guessing: missing fields raise HspResponseError with the raw data) ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(result: { data: unknown }): Record<string, unknown> {
  return isRecord(result.data) ? result.data : {};
}

function requireString(data: Record<string, unknown>, key: string, result: HspToolResult): string {
  const value = data[key];
  if (typeof value !== 'string' || value === '') {
    throw new HspResponseError(`${result.tool} response has no ${key}`, result.data);
  }
  return value;
}

function parsePrepared(result: HspToolResult): Prepared {
  const data = asRecord(result);
  for (const key of ['cart_hash', 'token_total_raw', 'quote_expires_at'])
    requireString(data, key, result);
  for (const key of ['eip712', 'payment_payload', 'payment_mandate_contents']) {
    if (data[key] === undefined)
      throw new HspResponseError(`prepare_payment response has no ${key}`, result.data);
  }
  return data as unknown as Prepared;
}

/** If the typed data is an EIP-3009 transfer, its to/from/value must match the quote. */
function checkTypedData(prepared: Prepared, payTo: string, payer: string): void {
  const typed = prepared.eip712 as { primaryType?: string; message?: Record<string, unknown> };
  if (typed?.primaryType !== 'TransferWithAuthorization' || !typed.message) return;
  const { to, from, value } = typed.message;
  if (typeof to === 'string' && !sameAddress(to, payTo)) {
    throw new HspResponseError(`EIP-712 message pays ${to}, not ${payTo}`, prepared.eip712);
  }
  if (typeof from === 'string' && !sameAddress(from, payer)) {
    throw new HspResponseError(`EIP-712 message is from ${from}, not ${payer}`, prepared.eip712);
  }
  if (value !== undefined && String(value) !== prepared.token_total_raw) {
    throw new HspResponseError(
      `EIP-712 value ${String(value)} differs from token_total_raw`,
      prepared.eip712,
    );
  }
}

function findStatus(data: Record<string, unknown>): string | null {
  const record = isRecord(data.payment) ? data.payment : data;
  return typeof record.status === 'string'
    ? record.status
    : typeof data.status === 'string'
      ? data.status
      : null;
}

function pickKey(props: string[], candidates: string[], tool: string): string {
  if (props.length === 0) return candidates[0]!; // schema gives no properties; use the guide's name
  const found = candidates.find((c) => props.includes(c));
  if (!found) {
    throw new HspSchemaError(
      `${tool} schema has none of [${candidates.join(', ')}]; it has [${props.join(', ')}]`,
    );
  }
  return found;
}

function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}
