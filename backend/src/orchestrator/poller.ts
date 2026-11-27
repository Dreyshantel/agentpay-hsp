import type { PaymentRepository } from '../db/payments.ts';
import type { PaymentFlow } from '../hsp/payment-flow.ts';
import type { HspService } from '../hsp/service.ts';
import type { SettlementService } from './settlement.ts';

/**
 * Every 15 seconds (the guide's interval): query HSP for each submitted payment, and
 * settle the ones that reached payment-safe or payment-finalized.
 *
 * It only queries when HSP is already connected, so a blocked connection is never
 * hammered. Payments stay in the database between runs, so a restart resumes them.
 */
export function startPoller(deps: {
  payments: PaymentRepository;
  hsp: HspService;
  flow: () => Promise<PaymentFlow | undefined>;
  settlement: SettlementService;
  onSettled?: (paymentId: string) => Promise<unknown>;
  intervalMs?: number;
  log: { warn: (obj: object, msg: string) => void };
}): () => void {
  let running = false;

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const active = deps.payments
        .list(500)
        .filter((p) =>
          ['SUBMITTED', 'PENDING_CONFIRMATION', 'SAFE', 'CONFIRMED'].includes(p.state),
        );
      if (active.length === 0) return;

      const needsQuery = active.some(
        (p) => p.state === 'SUBMITTED' || p.state === 'PENDING_CONFIRMATION',
      );
      const flow =
        needsQuery && deps.hsp.status().state === 'connected' ? await deps.flow() : undefined;

      for (const payment of active) {
        try {
          if (flow && (payment.state === 'SUBMITTED' || payment.state === 'PENDING_CONFIRMATION')) {
            await flow.query(payment.id);
          }
          const current = deps.payments.get(payment.id)!;
          if (current.state === 'SAFE' || current.state === 'CONFIRMED') {
            const outcome = await deps.settlement.settle(payment.id);
            if (outcome.status === 'settled') await deps.onSettled?.(payment.id);
          }
        } catch (error) {
          deps.log.warn({ paymentId: payment.id, err: error }, 'poller step failed; will retry');
        }
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void tick(), deps.intervalMs ?? 15_000);
  return () => clearInterval(timer);
}
