import { hspStatusAction } from '@agentpay/shared';

/**
 * Lifecycle of one agent-to-agent payment, from the buyer's request to the receipt on
 * HSK Chain. Every change goes through `transition()`, so an illegal jump (for example
 * submitting before signing, or cancelling after the Gateway broadcast) is impossible.
 */
export const PAYMENT_STATES = [
  'REQUESTED', //            buyer agent asked a seller for a service
  'TERMS_RECEIVED', //       seller replied with its payment terms
  'PROPOSED', //             AI turned the terms into a structured proposal
  'POLICY_REJECTED', //      policy engine said no (terminal)
  'AWAITING_HUMAN', //       above the review threshold; waiting for the user
  'APPROVED', //             cleared to start the HSP flow
  'ORDER_CREATED', //        HSP create_order returned flow_id + payment_request_id
  'PREPARED', //             HSP prepare_payment locked a 5-minute quote
  'SIGNED', //               user signed the EIP-712 data in their wallet
  'FINALIZED', //            HSP finalize_payment returned payment_mandate_json
  'SUBMITTED', //            HSP submit_payment accepted it (not final)
  'PENDING_CONFIRMATION', // 10+ minutes without a final status; still polling
  'SAFE', //                 payment-safe: on-chain, half the confirmations
  'CONFIRMED', //            payment-finalized: irreversible
  'SETTLED', //              verified and recorded in SettlementLedger (terminal)
  'FAILED', //               payment-failed or an unrecoverable error (terminal)
  'CANCELLED', //            user or agent stopped it before submission (terminal)
] as const;

export type PaymentState = (typeof PAYMENT_STATES)[number];

const NEXT: Record<PaymentState, readonly PaymentState[]> = {
  REQUESTED: ['TERMS_RECEIVED', 'FAILED', 'CANCELLED'],
  TERMS_RECEIVED: ['PROPOSED', 'FAILED', 'CANCELLED'],
  PROPOSED: ['APPROVED', 'AWAITING_HUMAN', 'POLICY_REJECTED'],
  POLICY_REJECTED: [],
  AWAITING_HUMAN: ['APPROVED', 'CANCELLED'],
  APPROVED: ['ORDER_CREATED', 'FAILED', 'CANCELLED'],
  ORDER_CREATED: ['PREPARED', 'FAILED', 'CANCELLED'],
  // PREPARED -> PREPARED = a fresh quote after the old one expired.
  PREPARED: ['SIGNED', 'PREPARED', 'FAILED', 'CANCELLED'],
  // Back to PREPARED when the quote expired before finalize/submit (guide: re-prepare, re-sign).
  SIGNED: ['FINALIZED', 'PREPARED', 'FAILED', 'CANCELLED'],
  FINALIZED: ['SUBMITTED', 'PREPARED', 'FAILED', 'CANCELLED'],
  // After submission the Gateway owns the broadcast: no cancelling, no re-preparing.
  SUBMITTED: ['PENDING_CONFIRMATION', 'SAFE', 'CONFIRMED', 'FAILED'],
  PENDING_CONFIRMATION: ['SAFE', 'CONFIRMED', 'FAILED'],
  SAFE: ['CONFIRMED', 'SETTLED', 'FAILED'],
  CONFIRMED: ['SETTLED'],
  SETTLED: [],
  FAILED: [],
  CANCELLED: [],
};

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: PaymentState,
    readonly to: PaymentState,
  ) {
    super(`Illegal payment transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: PaymentState, to: PaymentState): boolean {
  return NEXT[from].includes(to);
}

/** Returns `to` if the move is legal, otherwise throws. */
export function transition(from: PaymentState, to: PaymentState): PaymentState {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
  return to;
}

export function isTerminal(state: PaymentState): boolean {
  return NEXT[state].length === 0;
}

/**
 * Maps an HSP query_payment status to our state, following the guide:
 * in-flight and timeout statuses keep polling, payment-safe is NOT final,
 * and unknown statuses return undefined so the caller shows them as-is.
 */
export function stateForHspStatus(
  status: string,
  options: { pendingTooLong: boolean },
): PaymentState | undefined {
  switch (status) {
    case 'payment-safe':
      return 'SAFE';
    case 'payment-finalized':
      return 'CONFIRMED';
    case 'payment-failed':
      return 'FAILED';
    default:
      if (hspStatusAction(status) === 'keep-polling') {
        return options.pendingTooLong ? 'PENDING_CONFIRMATION' : 'SUBMITTED';
      }
      return undefined;
  }
}
