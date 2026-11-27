/**
 * Payment statuses returned by HSP's `query_payment` tool, exactly as listed in the
 * HSP Agentic Payment Setup and Execution Guide (revision 2026-10-30), plus
 * `payment-required` (awaiting payer) from HSP's API docs state machine.
 */
export const HSP_PAYMENT_STATUSES = [
  'payment-required',
  'payment-submitted',
  'payment-verified',
  'payment-processing',
  'payment-included',
  'payment-timeout',
  'payment-safe',
  'payment-finalized',
  'payment-failed',
] as const;

export type HspPaymentStatus = (typeof HSP_PAYMENT_STATUSES)[number];

/** What the guide tells an agent to do with each status. */
export type HspStatusAction = 'keep-polling' | 'stop-success' | 'stop-failure';

/**
 * Maps an HSP status to the action the guide prescribes.
 * - `payment-safe`: on-chain with half the required confirmations. Stop polling,
 *   but it must NOT be reported as finalized.
 * - `payment-finalized`: final, irreversible confirmation.
 * - `payment-timeout`: still recoverable, so keep polling the same payment.
 * Unknown strings return `undefined` so callers show the raw status instead of guessing.
 */
export function hspStatusAction(status: string): HspStatusAction | undefined {
  switch (status) {
    case 'payment-required':
    case 'payment-submitted':
    case 'payment-verified':
    case 'payment-processing':
    case 'payment-included':
    case 'payment-timeout':
      return 'keep-polling';
    case 'payment-safe':
    case 'payment-finalized':
      return 'stop-success';
    case 'payment-failed':
      return 'stop-failure';
    default:
      return undefined;
  }
}

export function isHspPaymentStatus(value: string): value is HspPaymentStatus {
  return (HSP_PAYMENT_STATUSES as readonly string[]).includes(value);
}
