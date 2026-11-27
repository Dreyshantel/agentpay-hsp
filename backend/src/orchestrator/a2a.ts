import { createHash, randomUUID } from 'node:crypto';
import type { PaymentAgent } from '../ai/payment-agent.ts';
import { agentTermsHash, type AgentRegistryService, type SellerCheck } from '../chain/registry.ts';
import type { Delivery } from '../agents/sellers.ts';
import type { ActivityRepository } from '../db/activity.ts';
import type { AgentRepository } from '../db/agents.ts';
import type { Payment, PaymentRepository } from '../db/payments.ts';
import type { SettingsRepository } from '../db/settings.ts';
import { evaluatePolicy, type PolicyDecision } from '../policy/engine.ts';

export class RequestError extends Error {
  override name = 'RequestError';
}

export type RequestOutcome = {
  conversationId: string;
  payment: Payment | null;
  outcome: 'approved' | 'needs_review' | 'rejected' | 'no_service';
  summary: string;
};

/**
 * Runs one agent-to-agent purchase up to the point where money can move:
 *   buyer request -> AI picks a seller + service -> seller replies with its terms
 *   -> AI reads the terms -> deterministic cross-check -> policy decision.
 * Every step is stored as a message, an AI decision or a payment event.
 * The HSP payment itself is then driven by the payment routes (with user approvals),
 * and the seller delivers only after the payment is SETTLED.
 */
export class A2AOrchestrator {
  constructor(
    private readonly deps: {
      agents: AgentRepository;
      payments: PaymentRepository;
      activity: ActivityRepository;
      settings: SettingsRepository;
      paymentAgent: PaymentAgent;
      sellers: Record<string, (parameter: string | null) => Promise<Delivery>>;
      /** AgentRegistry on HSK Chain. When set, every seller is checked on-chain before paying. */
      registry?: Pick<AgentRegistryService, 'checkSeller'>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async request(buyerAgentId: string, request: string): Promise<RequestOutcome> {
    const { agents, payments, activity, settings, paymentAgent } = this.deps;
    const buyer = agents.get(buyerAgentId);
    if (!buyer || buyer.role !== 'buyer')
      throw new RequestError(`${buyerAgentId} is not a buyer agent`);
    if (buyer.status !== 'active') throw new RequestError(`${buyer.name} is paused`);
    if (!buyer.walletAddress) throw new RequestError(`${buyer.name} has no wallet address set`);

    const conversationId = randomUUID();
    const catalog = agents
      .list()
      .filter((a) => a.role === 'seller' && a.status === 'active')
      .flatMap((seller) =>
        agents
          .servicesOf(seller.id)
          .filter((s) => s.active)
          .map((s) => ({
            serviceId: s.id,
            agentId: seller.id,
            agentName: seller.name,
            name: s.name,
            description: s.description,
            priceUsd: s.priceUsd,
          })),
      );

    const match = await paymentAgent.matchRequest(request, catalog);
    const entry = catalog.find((c) => c.serviceId === match.serviceId);
    if (!entry) {
      const summary = `No seller offers what was asked for. ${match.reason}`;
      activity.addMessage({
        conversationId,
        fromAgentId: buyer.id,
        toAgentId: buyer.id,
        kind: 'error',
        body: { request, summary },
      });
      return { conversationId, payment: null, outcome: 'no_service', summary };
    }

    const seller = agents.get(entry.agentId)!;
    const service = agents.getService(entry.serviceId)!;
    if (!seller.walletAddress) throw new RequestError(`${seller.name} has no wallet address set`);

    // 1. Buyer -> seller: the request.
    activity.addMessage({
      conversationId,
      fromAgentId: buyer.id,
      toAgentId: seller.id,
      kind: 'request',
      body: {
        request,
        serviceId: service.id,
        parameter: match.parameter,
        matchedBy: match.source,
        reason: match.reason,
      },
    });

    // 2. Seller -> buyer: its published terms, with an expiry and a hash of the terms.
    const now = this.now();
    const offerMinutes = Number(
      (service.terms as { offerValidMinutes?: number }).offerValidMinutes ?? 30,
    );
    const expiresAt = new Date(now.getTime() + offerMinutes * 60_000).toISOString();
    const termsHash = createHash('sha256').update(JSON.stringify(service.terms)).digest('hex');
    const sellerServices = agents.servicesOf(seller.id);
    // The seller's whole published terms, as registered in AgentRegistry.
    const publishedTermsHash = agentTermsHash(sellerServices);
    const registryCheck = this.deps.registry
      ? await this.deps.registry.checkSeller(seller, sellerServices, seller.walletAddress)
      : undefined;
    activity.addMessage({
      conversationId,
      fromAgentId: seller.id,
      toAgentId: buyer.id,
      kind: 'terms',
      body: {
        serviceId: service.id,
        terms: service.terms,
        payTo: seller.walletAddress,
        expiresAt,
        termsHash,
        publishedTermsHash,
        registry: registryCheck ?? null,
      },
    });

    let payment = payments.create(
      {
        conversationId,
        payerAgentId: buyer.id,
        payeeAgentId: seller.id,
        serviceId: service.id,
        amountUsd: service.priceUsd,
      },
      now,
    );
    payments.advance(
      payment.id,
      'TERMS_RECEIVED',
      { payTo: seller.walletAddress },
      {
        terms: service.terms,
        termsHash,
        publishedTermsHash,
        registry: registryCheck ?? null,
        expiresAt,
        parameter: match.parameter,
      },
    );

    // 3. The Payment Agent reads the terms (AI, cross-checked in code).
    const reading = await paymentAgent.readTerms(service.terms, service.priceUsd);
    const option = settings.paymentOption();
    const proposal = {
      payerAgentId: buyer.id,
      payeeAgentId: seller.id,
      serviceId: service.id,
      payTo: seller.walletAddress,
      // Always the published price, never a number read by the model.
      amountUsd: service.priceUsd,
      token: option
        ? { chainId: option.chainId, address: option.contractAddress }
        : { chainId: 0, address: 'none' },
      expiresAt,
    };
    payments.advance(payment.id, 'PROPOSED', {}, { proposal, reading });

    // 4. Policy decides (deterministic).
    const policy = settings.policy();
    const decision = evaluatePolicy(
      proposal,
      {
        maxPerPaymentUsd: policy.maxPerPaymentUsd,
        dailyLimitUsd: policy.dailyLimitUsd,
        humanReviewAboveUsd: policy.humanReviewAboveUsd,
        allowedRecipients: agents
          .list()
          .filter((a) => a.role === 'seller' && a.status === 'active' && a.walletAddress)
          .map((a) => a.walletAddress!),
        supportedTokens: option
          ? [{ chainId: option.chainId, address: option.contractAddress }]
          : [],
        duplicateWindowMs: policy.duplicateWindowMinutes * 60_000,
        minTimeToExpiryMs: policy.minTimeToExpiryMinutes * 60_000,
      },
      {
        now,
        spentTodayUsd: payments.spentTodayUsd(buyer.id, now),
        recentPayments: payments
          .recentByPayer(
            buyer.id,
            new Date(now.getTime() - policy.duplicateWindowMinutes * 60_000).toISOString(),
          )
          .filter((p) => p.id !== payment.id),
      },
    );
    const final = withRegistryCheck(
      withReadingIssues(decision, reading.issues, Boolean(option)),
      registryCheck,
    );

    const next =
      final.decision === 'approve'
        ? 'APPROVED'
        : final.decision === 'needs_human'
          ? 'AWAITING_HUMAN'
          : 'POLICY_REJECTED';
    payment = payments.advance(payment.id, next, { policy: final }, { policy: final });

    activity.addMessage({
      conversationId,
      fromAgentId: buyer.id,
      toAgentId: seller.id,
      kind: 'status',
      body: { paymentId: payment.id, state: payment.state, summary: final.summary },
    });

    return {
      conversationId,
      payment,
      outcome:
        final.decision === 'approve'
          ? 'approved'
          : final.decision === 'needs_human'
            ? 'needs_review'
            : 'rejected',
      summary: final.summary,
    };
  }

  /** The user approves a payment that needed review. */
  approveReview(paymentId: string): Payment {
    return this.deps.payments.advance(paymentId, 'APPROVED', {}, { approvedBy: 'user' });
  }

  cancel(paymentId: string, reason = 'Cancelled by user'): Payment {
    return this.deps.payments.advance(paymentId, 'CANCELLED', { error: reason }, { reason });
  }

  /** The seller delivers after settlement. Safe to call more than once. */
  async deliver(paymentId: string): Promise<{ delivered: boolean; reason?: string }> {
    const { payments, activity } = this.deps;
    const payment = payments.get(paymentId);
    if (!payment || payment.state !== 'SETTLED')
      return { delivered: false, reason: 'Payment is not SETTLED' };
    const already = activity
      .messages(payment.conversationId)
      .some(
        (m) => m.kind === 'delivery' && (m.body as { paymentId?: string }).paymentId === paymentId,
      );
    if (already) return { delivered: true, reason: 'Already delivered' };

    const handler = this.deps.sellers[payment.serviceId];
    const parameter =
      (payments.latestEvent(paymentId, 'TERMS_RECEIVED')?.detail as { parameter?: string | null })
        ?.parameter ?? null;
    const result: Delivery = handler
      ? await handler(parameter)
      : { ok: false, error: `No handler for ${payment.serviceId}`, source: 'none' };

    activity.addMessage({
      conversationId: payment.conversationId,
      fromAgentId: payment.payeeAgentId,
      toAgentId: payment.payerAgentId,
      kind: result.ok ? 'delivery' : 'error',
      body: { paymentId, settlementTx: payment.txHash, ledgerTx: payment.ledgerTxHash, ...result },
    });
    return { delivered: result.ok, reason: result.ok ? undefined : result.error };
  }
}

/** Problems found while reading the terms tighten the decision; they never loosen it. */
function withReadingIssues(
  decision: PolicyDecision,
  issues: string[],
  hasOption: boolean,
): PolicyDecision {
  const checks = [...decision.checks];
  if (!hasOption) {
    checks.push({
      rule: 'token_supported',
      passed: false,
      reason: 'No HSP payment option selected yet (Settings, after get_chain_config)',
    });
  }
  const hard = issues.filter((i) =>
    /does not match the published price|validity period is missing/.test(i),
  );
  if (hard.length || !hasOption) {
    const reasons = [...hard, ...(hasOption ? [] : ['No HSP payment option selected yet'])];
    return { decision: 'reject', checks, summary: `Rejected: ${reasons.join('; ')}.` };
  }
  if (issues.length && decision.decision === 'approve') {
    return {
      decision: 'needs_human',
      checks,
      summary: `Needs your review: the Payment Agent flagged ${issues.join('; ')}.`,
    };
  }
  return { ...decision, checks };
}

/**
 * The on-chain check of the seller also only tightens: a wallet or terms mismatch rejects,
 * an unregistered seller or an unreachable registry needs the user's review.
 */
function withRegistryCheck(
  decision: PolicyDecision,
  check: SellerCheck | undefined,
): PolicyDecision {
  if (!check) return decision;
  const passed = check.outcome === 'verified';
  const checks = [
    ...decision.checks,
    { rule: 'seller_registered' as const, passed, reason: check.reason },
  ];
  if (passed) return { ...decision, checks };
  if (check.outcome === 'mismatch' || decision.decision === 'reject') {
    const summary =
      decision.decision === 'reject' ? decision.summary : `Rejected: ${check.reason}.`;
    return { decision: 'reject', checks, summary };
  }
  return {
    decision: 'needs_human',
    checks,
    summary: `Needs your review: ${check.reason}.`,
  };
}
