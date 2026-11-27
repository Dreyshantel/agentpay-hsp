import { formatUsd, parseUsd, type MicroUsd } from './money.ts';

/**
 * The deterministic gate between the AI and the money. The AI produces a proposal;
 * only this module can approve it, and it uses no AI, randomness, network or clock
 * of its own (the caller passes `now`), so every decision is reproducible in a test.
 *
 * Even an "approve" still goes through the two explicit user confirmations the HSP
 * guide requires (before signing and before submission). "needs_human" adds a review
 * step before the payment flow even starts.
 */

/** A payment the AI layer proposes after reading the seller's terms. */
export type PaymentProposal = {
  payerAgentId: string;
  payeeAgentId: string;
  serviceId: string;
  /** Recipient address (HSP `pay_to`). */
  payTo: string;
  /** Price in USD as a decimal string, as HSP carts are priced in USD. */
  amountUsd: string;
  /** Token the seller wants, identified by chain and contract (from get_chain_config). */
  token: { chainId: number; address: string };
  /** When the seller's offer expires (HSP `cart_expiry`, RFC3339). */
  expiresAt: string;
};

export type PolicyConfig = {
  maxPerPaymentUsd: string;
  dailyLimitUsd: string;
  /** Payments above this need a human review before the flow starts. */
  humanReviewAboveUsd: string;
  /** Lower-case recipient addresses the payer may pay. */
  allowedRecipients: string[];
  /** Tokens HSP supports, from get_chain_config. Never hardcoded from memory. */
  supportedTokens: { chainId: number; address: string }[];
  /** Same payer, payee, service and amount within this window counts as a duplicate. */
  duplicateWindowMs: number;
  /** The offer must stay valid at least this long, to leave time for both approvals. */
  minTimeToExpiryMs: number;
};

export type PolicyContext = {
  now: Date;
  /** Total already paid today (USD string), from the payments store. */
  spentTodayUsd: string;
  /** Recent payments by this payer, from the payments store. */
  recentPayments: {
    payeeAgentId: string;
    serviceId: string;
    amountUsd: string;
    createdAt: string;
  }[];
};

export type PolicyRule =
  | 'amount_valid'
  | 'max_per_payment'
  | 'daily_limit'
  | 'recipient_allowed'
  | 'token_supported'
  | 'offer_not_expired'
  | 'not_duplicate'
  | 'seller_registered'
  | 'human_review';

export type PolicyCheck = { rule: PolicyRule; passed: boolean; reason: string };

export type PolicyDecision = {
  decision: 'approve' | 'reject' | 'needs_human';
  checks: PolicyCheck[];
  /** One plain-language sentence for the UI and the AI Activity log. */
  summary: string;
};

export function evaluatePolicy(
  proposal: PaymentProposal,
  config: PolicyConfig,
  context: PolicyContext,
): PolicyDecision {
  const checks: PolicyCheck[] = [];
  const add = (rule: PolicyRule, passed: boolean, reason: string) =>
    checks.push({ rule, passed, reason });

  const amount = parseUsd(proposal.amountUsd);
  const maxPerPayment = mustParse(config.maxPerPaymentUsd, 'maxPerPaymentUsd');
  const dailyLimit = mustParse(config.dailyLimitUsd, 'dailyLimitUsd');
  const reviewAbove = mustParse(config.humanReviewAboveUsd, 'humanReviewAboveUsd');
  const spentToday = mustParse(context.spentTodayUsd, 'spentTodayUsd');

  // 1. Amount must be a positive, exact USD value.
  if (amount === undefined || amount <= 0n) {
    add('amount_valid', false, `"${proposal.amountUsd}" is not a positive USD amount`);
    return finish(checks);
  }
  add('amount_valid', true, `$${formatUsd(amount)} is a valid amount`);

  // 2. Per-payment cap.
  add(
    'max_per_payment',
    amount <= maxPerPayment,
    amount <= maxPerPayment
      ? `$${formatUsd(amount)} is within the $${formatUsd(maxPerPayment)} per-payment limit`
      : `$${formatUsd(amount)} exceeds the $${formatUsd(maxPerPayment)} per-payment limit`,
  );

  // 3. Daily cap.
  const afterThis = spentToday + amount;
  add(
    'daily_limit',
    afterThis <= dailyLimit,
    afterThis <= dailyLimit
      ? `$${formatUsd(afterThis)} spent today would stay within the $${formatUsd(dailyLimit)} daily limit`
      : `$${formatUsd(afterThis)} would exceed the $${formatUsd(dailyLimit)} daily limit`,
  );

  // 4. Recipient allowlist.
  const recipient = proposal.payTo.toLowerCase();
  const allowed = config.allowedRecipients.map((a) => a.toLowerCase()).includes(recipient);
  add(
    'recipient_allowed',
    allowed,
    allowed
      ? `${proposal.payTo} is an approved recipient`
      : `${proposal.payTo} is not on the approved recipient list`,
  );

  // 5. Token must be one HSP supports.
  const tokenOk = config.supportedTokens.some(
    (t) =>
      t.chainId === proposal.token.chainId &&
      t.address.toLowerCase() === proposal.token.address.toLowerCase(),
  );
  add(
    'token_supported',
    tokenOk,
    tokenOk
      ? `Token ${proposal.token.address} on chain ${proposal.token.chainId} is supported by HSP`
      : `Token ${proposal.token.address} on chain ${proposal.token.chainId} is not in HSP's supported tokens`,
  );

  // 6. Offer must not be expired, with time left for both approvals.
  const expiresAtMs = Date.parse(proposal.expiresAt);
  const remainingMs = expiresAtMs - context.now.getTime();
  const expiryOk = Number.isFinite(expiresAtMs) && remainingMs >= config.minTimeToExpiryMs;
  add(
    'offer_not_expired',
    expiryOk,
    !Number.isFinite(expiresAtMs)
      ? `Expiry "${proposal.expiresAt}" is not a valid date`
      : expiryOk
        ? `Offer valid for ${Math.floor(remainingMs / 60_000)} more minutes`
        : remainingMs <= 0
          ? 'Offer has already expired'
          : `Only ${Math.floor(remainingMs / 1000)}s left; at least ${Math.floor(config.minTimeToExpiryMs / 1000)}s needed to approve and sign`,
  );

  // 7. Duplicate detection.
  const windowStart = context.now.getTime() - config.duplicateWindowMs;
  const duplicate = context.recentPayments.find(
    (p) =>
      p.payeeAgentId === proposal.payeeAgentId &&
      p.serviceId === proposal.serviceId &&
      parseUsd(p.amountUsd) === amount &&
      Date.parse(p.createdAt) >= windowStart,
  );
  add(
    'not_duplicate',
    !duplicate,
    duplicate
      ? `Same service and amount already paid at ${duplicate.createdAt}`
      : 'No matching payment in the duplicate window',
  );

  // 8. Human review threshold (only matters if every hard rule passed).
  const needsReview = amount > reviewAbove;
  add(
    'human_review',
    !needsReview,
    needsReview
      ? `$${formatUsd(amount)} is above the $${formatUsd(reviewAbove)} review threshold`
      : `$${formatUsd(amount)} is at or below the $${formatUsd(reviewAbove)} review threshold`,
  );

  return finish(checks);
}

function finish(checks: PolicyCheck[]): PolicyDecision {
  const failedHard = checks.filter((c) => !c.passed && c.rule !== 'human_review');
  if (failedHard.length > 0) {
    return {
      decision: 'reject',
      checks,
      summary: `Rejected: ${failedHard.map((c) => c.reason).join('; ')}.`,
    };
  }
  const review = checks.find((c) => c.rule === 'human_review' && !c.passed);
  if (review) {
    return { decision: 'needs_human', checks, summary: `Needs your review: ${review.reason}.` };
  }
  return {
    decision: 'approve',
    checks,
    summary: 'Approved by policy. You will still confirm before signing and before submission.',
  };
}

function mustParse(value: string, name: string): MicroUsd {
  const parsed = parseUsd(value);
  if (parsed === undefined)
    throw new Error(`Policy config/context "${name}" is not a USD amount: ${value}`);
  return parsed;
}
