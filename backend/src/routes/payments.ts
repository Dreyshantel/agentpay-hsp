import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AgentRepository } from '../db/agents.ts';
import type { PaymentRepository } from '../db/payments.ts';
import { PaymentFlow } from '../hsp/payment-flow.ts';
import type { HspService } from '../hsp/service.ts';

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const OptionBody = z.object({
  option: z.object({
    network: z.string().min(1),
    chainId: z.number().int().positive(),
    contractAddress: Address,
    coin: z.string().min(1),
    decimals: z.number().int().min(0).max(36),
    protocol: z.enum(['eip3009', 'permit2']),
  }),
  itemLabel: z.string().min(1).max(200).optional(),
});

const Confirmation = z.object({
  payTo: Address,
  payer: Address,
  tokenTotalRaw: z.string().regex(/^\d+$/),
});

const SignatureBody = z.object({
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  confirmation: Confirmation,
});

const SubmitBody = z.object({ confirmation: Confirmation });
const PrepareBody = z.object({ protocol: z.enum(['eip3009', 'permit2']) });

type Deps = {
  hsp: HspService;
  payments: PaymentRepository;
  agents: AgentRepository;
  merchantName: string | undefined;
};

/**
 * One route per step of HSP's flow. The UI calls them in order; each step checks the
 * payment's current state, so calling a step out of order is refused (409).
 */
export function registerPaymentRoutes(app: FastifyInstance, deps: Deps): void {
  async function flow(reply: FastifyReply): Promise<PaymentFlow | undefined> {
    if (!deps.merchantName) {
      void reply.code(409).send({
        error: 'merchant_name_not_set',
        message: 'Set HSP_MERCHANT_NAME (your team name) in .env and restart the backend.',
      });
      return undefined;
    }
    return new PaymentFlow(await deps.hsp.get(), deps.payments, deps.agents, {
      merchantName: deps.merchantName,
    });
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown, reply: FastifyReply): T | undefined {
    const result = schema.safeParse(body ?? {});
    if (!result.success) {
      void reply.code(400).send({ error: 'invalid_request', issues: result.error.issues });
      return undefined;
    }
    return result.data;
  }

  app.get('/hsp/status', async () => deps.hsp.status());

  app.get('/hsp/chain-config', async () => ({ chainConfig: await deps.hsp.getChainConfig() }));

  app.post<{ Params: { id: string } }>('/payments/:id/order', async (request, reply) => {
    const body = parse(OptionBody, request.body, reply);
    if (!body) return;
    const payment = deps.payments.get(request.params.id);
    if (!payment) return reply.code(404).send({ error: 'payment_not_found' });
    const service = deps.agents.getService(payment.serviceId);
    const f = await flow(reply);
    if (!f) return;
    const offerMinutes = Number(
      (service?.terms as { offerValidMinutes?: number })?.offerValidMinutes ?? 30,
    );
    return f.createOrder(
      payment.id,
      body.option,
      body.itemLabel ?? service?.name ?? 'Agent service',
      new Date(Date.now() + offerMinutes * 60_000),
    );
  });

  app.post<{ Params: { id: string } }>('/payments/:id/prepare', async (request, reply) => {
    const body = parse(PrepareBody, request.body, reply);
    if (!body) return;
    const f = await flow(reply);
    if (!f) return;
    return f.prepare(request.params.id, body.protocol);
  });

  app.post<{ Params: { id: string } }>('/payments/:id/signature', async (request, reply) => {
    const body = parse(SignatureBody, request.body, reply);
    if (!body) return;
    const f = await flow(reply);
    if (!f) return;
    return f.recordSignature(request.params.id, body.signature, body.confirmation);
  });

  app.post<{ Params: { id: string } }>('/payments/:id/finalize', async (request, reply) => {
    const f = await flow(reply);
    if (!f) return;
    return f.finalize(request.params.id);
  });

  app.post<{ Params: { id: string } }>('/payments/:id/submit', async (request, reply) => {
    const body = parse(SubmitBody, request.body, reply);
    if (!body) return;
    const f = await flow(reply);
    if (!f) return;
    return f.submit(request.params.id, body.confirmation);
  });

  app.post<{ Params: { id: string } }>('/payments/:id/query', async (request, reply) => {
    const f = await flow(reply);
    if (!f) return;
    return f.query(request.params.id);
  });
}
