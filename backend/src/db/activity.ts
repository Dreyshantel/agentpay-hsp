import { randomUUID } from 'node:crypto';
import type { Db } from './database.ts';

export type MessageKind = 'request' | 'terms' | 'status' | 'delivery' | 'error';

export type AgentMessage = {
  id: string;
  conversationId: string;
  fromAgentId: string;
  toAgentId: string;
  kind: MessageKind;
  body: unknown;
  createdAt: string;
};

export type AiDecision = {
  id: number;
  paymentId: string | null;
  kind: string;
  model: string;
  input: string;
  output: unknown;
  createdAt: string;
};

/** Agent-to-agent messages and AI decisions: the record behind the Conversations and AI Activity pages. */
export class ActivityRepository {
  constructor(private readonly db: Db) {}

  addMessage(message: Omit<AgentMessage, 'id' | 'createdAt'>, now = new Date()): AgentMessage {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, from_agent_id, to_agent_id, kind, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        message.conversationId,
        message.fromAgentId,
        message.toAgentId,
        message.kind,
        JSON.stringify(message.body),
        now.toISOString(),
      );
    return { ...message, id, createdAt: now.toISOString() };
  }

  messages(conversationId?: string): AgentMessage[] {
    const rows = conversationId
      ? this.db
          .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid')
          .all(conversationId)
      : this.db
          .prepare('SELECT * FROM messages ORDER BY created_at DESC, rowid DESC LIMIT 500')
          .all();
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      fromAgentId: String(row.from_agent_id),
      toAgentId: String(row.to_agent_id),
      kind: row.kind as MessageKind,
      body: JSON.parse(String(row.body)) as unknown,
      createdAt: String(row.created_at),
    }));
  }

  addDecision(decision: Omit<AiDecision, 'id' | 'createdAt'>, now = new Date()): void {
    this.db
      .prepare(
        'INSERT INTO ai_decisions (payment_id, kind, model, input, output, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        decision.paymentId,
        decision.kind,
        decision.model,
        decision.input,
        JSON.stringify(decision.output),
        now.toISOString(),
      );
  }

  decisions(limit = 200): AiDecision[] {
    return this.db
      .prepare('SELECT * FROM ai_decisions ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((row) => ({
        id: Number(row.id),
        paymentId: (row.payment_id as string | null) ?? null,
        kind: String(row.kind),
        model: String(row.model),
        input: String(row.input),
        output: JSON.parse(String(row.output)) as unknown,
        createdAt: String(row.created_at),
      }));
  }
}
