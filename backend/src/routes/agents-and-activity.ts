import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ActivityRepository } from '../db/activity.ts';
import type { PaymentRepository } from '../db/payments.ts';
import type { SettingsRepository } from '../db/settings.ts';
import { formatUsd, parseUsd } from '../policy/money.ts';
import { RequestError, type A2AOrchestrator } from '../orchestrator/a2a.ts';

const RequestBody = z.object({
  buyerAgentId: z.string().min(1),
  request: z.string().trim().min(3).max(500),
});

/** Conversations (agent-to-agent requests), AI activity, settings and the overview stats. */
export function registerActivityRoutes(
  app: FastifyInstance,
  deps: {
    orchestrator: A2AOrchestrator;
    activity: ActivityRepository;
    payments: PaymentRepository;
    settings: SettingsRepository;
  },
): void {
  const { orchestrator, activity, payments, settings } = deps;

  app.post('/conversations', async (request, reply) => {
    const body = RequestBody.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({ error: 'invalid_request', issues: body.error.issues });
    try {
      return await orchestrator.request(body.data.buyerAgentId, body.data.request);
    } catch (error) {
      if (error instanceof RequestError)
        return reply.code(409).send({ error: 'request_refused', message: error.message });
      throw error;
    }
  });

  app.get('/conversations', async () => {
    const messages = activity.messages();
    const byConversation = new Map<string, typeof messages>();
    for (const m of messages)
      byConversation.set(m.conversationId, [...(byConversation.get(m.conversationId) ?? []), m]);
    const all = payments.list(500);
    return [...byConversation.entries()].map(([id, list]) => {
      const sorted = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return {
        id,
        startedAt: sorted[0]!.createdAt,
        lastAt: sorted.at(-1)!.createdAt,
        messages: sorted,
        payment: all.find((p) => p.conversationId === id) ?? null,
      };
    });
  });

  app.get<{ Params: { id: string } }>('/conversations/:id', async (request, reply) => {
    const messages = activity.messages(request.params.id);
    if (messages.length === 0) return reply.code(404).send({ error: 'conversation_not_found' });
    return {
      id: request.params.id,
      messages,
      payment: payments.list(500).find((p) => p.conversationId === request.params.id) ?? null,
    };
  });

  app.post<{ Params: { id: string } }>('/payments/:id/approve-review', async (request) =>
    orchestrator.approveReview(request.params.id),
  );
  app.post<{ Params: { id: string } }>('/payments/:id/cancel', async (request) =>
    orchestrator.cancel(request.params.id),
  );
  app.post<{ Params: { id: string } }>('/payments/:id/deliver', async (request) =>
    orchestrator.deliver(request.params.id),
  );

  app.get('/ai/decisions', async () => activity.decisions());

  app.get('/settings/policy', async () => settings.policy());
  app.put('/settings/policy', async (request, reply) => {
    try {
      return settings.setPolicy(request.body);
    } catch (error) {
      return reply.code(400).send({
        error: 'invalid_policy',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
  app.get('/settings/payment-option', async () => ({ option: settings.paymentOption() }));
  app.put('/settings/payment-option', async (request, reply) => {
    try {
      return { option: settings.setPaymentOption(request.body) };
    } catch (error) {
      return reply.code(400).send({
        error: 'invalid_payment_option',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  /** Overview numbers, computed from stored payments only. */
  app.get('/stats', async () => {
    const all = payments.list(10_000);
    const settled = all.filter((p) => p.state === 'SETTLED');
    const pending = all.filter((p) =>
      [
        'APPROVED',
        'AWAITING_HUMAN',
        'ORDER_CREATED',
        'PREPARED',
        'SIGNED',
        'FINALIZED',
        'SUBMITTED',
        'PENDING_CONFIRMATION',
        'SAFE',
        'CONFIRMED',
      ].includes(p.state),
    );
    const volume = settled.reduce((sum, p) => sum + (parseUsd(p.amountUsd) ?? 0n), 0n);
    return {
      totalPayments: all.length,
      settledPayments: settled.length,
      pendingPayments: pending.length,
      rejectedPayments: all.filter((p) => p.state === 'POLICY_REJECTED').length,
      settledVolumeUsd: formatUsd(volume),
    };
  });
}
