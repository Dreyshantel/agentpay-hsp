import { randomUUID } from 'node:crypto';
import { transition, type PaymentState } from '../orchestrator/state-machine.ts';
import { formatUsd, parseUsd } from '../policy/money.ts';
import type { Db } from './database.ts';

export type Payment = {
  id: string;
  conversationId: string;
  payerAgentId: string;
  payeeAgentId: string;
  serviceId: string;
  amountUsd: string;
  state: PaymentState;
  payTo: string | null;
  tokenChainId: number | null;
  tokenAddress: string | null;
  policy: unknown;
  hspFlowId: string | null;
  hspPaymentRequestId: string | null;
  hspStatus: string | null;
  cartHash: string | null;
  tokenTotalRaw: string | null;
  txHash: string | null;
  ledgerTxHash: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaymentEvent = {
  id: number;
  paymentId: string;
  fromState: PaymentState | null;
  toState: PaymentState;
  detail: unknown;
  createdAt: string;
};

/** Fields that may be filled in as the payment moves through HSP. */
export type PaymentUpdate = Partial<
  Pick<
    Payment,
    | 'payTo'
    | 'tokenChainId'
    | 'tokenAddress'
    | 'policy'
    | 'hspFlowId'
    | 'hspPaymentRequestId'
    | 'hspStatus'
    | 'cartHash'
    | 'tokenTotalRaw'
    | 'txHash'
    | 'ledgerTxHash'
    | 'error'
  >
>;

const COLUMNS: Record<keyof PaymentUpdate, string> = {
  payTo: 'pay_to',
  tokenChainId: 'token_chain_id',
  tokenAddress: 'token_address',
  policy: 'policy',
  hspFlowId: 'hsp_flow_id',
  hspPaymentRequestId: 'hsp_payment_request_id',
  hspStatus: 'hsp_status',
  cartHash: 'cart_hash',
  tokenTotalRaw: 'token_total_raw',
  txHash: 'tx_hash',
  ledgerTxHash: 'ledger_tx_hash',
  error: 'error',
};

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function toPayment(row: Row): Payment {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    payerAgentId: String(row.payer_agent_id),
    payeeAgentId: String(row.payee_agent_id),
    serviceId: String(row.service_id),
    amountUsd: String(row.amount_usd),
    state: row.state as PaymentState,
    payTo: str(row.pay_to),
    tokenChainId: row.token_chain_id === null ? null : Number(row.token_chain_id),
    tokenAddress: str(row.token_address),
    policy: row.policy === null ? null : (JSON.parse(String(row.policy)) as unknown),
    hspFlowId: str(row.hsp_flow_id),
    hspPaymentRequestId: str(row.hsp_payment_request_id),
    hspStatus: str(row.hsp_status),
    cartHash: str(row.cart_hash),
    tokenTotalRaw: str(row.token_total_raw),
    txHash: str(row.tx_hash),
    ledgerTxHash: str(row.ledger_tx_hash),
    error: str(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Stores payments and their full history. Every state change goes through the state
 * machine and is written together with a payment_events row in one transaction, so the
 * trace from request to settlement can always be replayed.
 */
export class PaymentRepository {
  constructor(private readonly db: Db) {}

  create(
    input: {
      conversationId: string;
      payerAgentId: string;
      payeeAgentId: string;
      serviceId: string;
      amountUsd: string;
    },
    now = new Date(),
  ): Payment {
    if (parseUsd(input.amountUsd) === undefined) {
      throw new Error(`Invalid USD amount: ${input.amountUsd}`);
    }
    const id = randomUUID();
    const ts = now.toISOString();
    this.inTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO payments (id, conversation_id, payer_agent_id, payee_agent_id, service_id,
             amount_usd, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?)`,
        )
        .run(
          id,
          input.conversationId,
          input.payerAgentId,
          input.payeeAgentId,
          input.serviceId,
          input.amountUsd,
          ts,
          ts,
        );
      this.addEvent(id, null, 'REQUESTED', {}, ts);
    });
    return this.get(id)!;
  }

  get(id: string): Payment | undefined {
    const row = this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
    return row ? toPayment(row) : undefined;
  }

  list(limit = 100): Payment[] {
    return this.db
      .prepare('SELECT * FROM payments ORDER BY created_at DESC LIMIT ?')
      .all(limit)
      .map(toPayment);
  }

  /** Moves a payment to `to` (if the state machine allows it) and stores any new fields. */
  advance(
    id: string,
    to: PaymentState,
    update: PaymentUpdate = {},
    detail: unknown = {},
    now = new Date(),
  ): Payment {
    const current = this.get(id);
    if (!current) throw new Error(`Unknown payment: ${id}`);
    transition(current.state, to); // throws IllegalTransitionError on an illegal move

    const ts = now.toISOString();
    const sets = ['state = ?', 'updated_at = ?'];
    const values: (string | number | null)[] = [to, ts];
    for (const [key, value] of Object.entries(update) as [keyof PaymentUpdate, unknown][]) {
      sets.push(`${COLUMNS[key]} = ?`);
      values.push(key === 'policy' ? JSON.stringify(value) : (value as string | number | null));
    }

    this.inTransaction(() => {
      this.db.prepare(`UPDATE payments SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      this.addEvent(id, current.state, to, detail, ts);
    });
    return this.get(id)!;
  }

  /** Updates fields without changing state (e.g. a new HSP status while still polling). */
  patch(id: string, update: PaymentUpdate, now = new Date()): Payment {
    const entries = Object.entries(update) as [keyof PaymentUpdate, unknown][];
    if (entries.length === 0) return this.get(id)!;
    const sets = entries.map(([key]) => `${COLUMNS[key]} = ?`);
    const values = entries.map(([key, value]) =>
      key === 'policy' ? JSON.stringify(value) : (value as string | number | null),
    );
    const result = this.db
      .prepare(`UPDATE payments SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...values, now.toISOString(), id);
    if (result.changes === 0) throw new Error(`Unknown payment: ${id}`);
    return this.get(id)!;
  }

  /** The most recent event that moved this payment into `state`, if any. */
  latestEvent(paymentId: string, state: PaymentState): PaymentEvent | undefined {
    return this.events(paymentId)
      .filter((event) => event.toState === state)
      .at(-1);
  }

  events(paymentId: string): PaymentEvent[] {
    return this.db
      .prepare('SELECT * FROM payment_events WHERE payment_id = ? ORDER BY id')
      .all(paymentId)
      .map((row) => ({
        id: Number(row.id),
        paymentId: String(row.payment_id),
        fromState: (row.from_state as PaymentState | null) ?? null,
        toState: row.to_state as PaymentState,
        detail: JSON.parse(String(row.detail)) as unknown,
        createdAt: String(row.created_at),
      }));
  }

  /** USD already committed today by this payer (payments that reached submission or beyond). */
  spentTodayUsd(payerAgentId: string, now = new Date()): string {
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const rows = this.db
      .prepare(
        `SELECT amount_usd FROM payments
         WHERE payer_agent_id = ? AND created_at >= ?
           AND state IN ('SUBMITTED', 'PENDING_CONFIRMATION', 'SAFE', 'CONFIRMED', 'SETTLED')`,
      )
      .all(payerAgentId, dayStart.toISOString());
    const total = rows.reduce((sum, row) => sum + (parseUsd(String(row.amount_usd)) ?? 0n), 0n);
    return formatUsd(total);
  }

  /** Recent non-failed payments by this payer, for duplicate detection. */
  recentByPayer(payerAgentId: string, sinceIso: string) {
    return this.db
      .prepare(
        `SELECT id, payee_agent_id, service_id, amount_usd, created_at FROM payments
         WHERE payer_agent_id = ? AND created_at >= ?
           AND state NOT IN ('FAILED', 'CANCELLED', 'POLICY_REJECTED')`,
      )
      .all(payerAgentId, sinceIso)
      .map((row) => ({
        id: String(row.id),
        payeeAgentId: String(row.payee_agent_id),
        serviceId: String(row.service_id),
        amountUsd: String(row.amount_usd),
        createdAt: String(row.created_at),
      }));
  }

  private addEvent(
    paymentId: string,
    from: PaymentState | null,
    to: PaymentState,
    detail: unknown,
    ts: string,
  ): void {
    this.db
      .prepare(
        'INSERT INTO payment_events (payment_id, from_state, to_state, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(paymentId, from, to, JSON.stringify(detail ?? {}), ts);
  }

  private inTransaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
