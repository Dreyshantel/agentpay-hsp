import type { Db } from './database.ts';

export type Agent = {
  id: string;
  name: string;
  role: 'buyer' | 'seller';
  description: string;
  capabilities: string[];
  walletAddress: string | null;
  status: 'active' | 'paused';
  onchainTxHash: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Service = {
  id: string;
  agentId: string;
  name: string;
  description: string;
  priceUsd: string;
  terms: Record<string, unknown>;
  active: boolean;
  createdAt: string;
};

export type NewAgent = Pick<Agent, 'id' | 'name' | 'role' | 'description' | 'capabilities'> & {
  walletAddress?: string | null;
};

export type NewService = Omit<Service, 'active' | 'createdAt'>;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Row = Record<string, unknown>;

function toAgent(row: Row): Agent {
  return {
    id: String(row.id),
    name: String(row.name),
    role: row.role as Agent['role'],
    description: String(row.description),
    capabilities: JSON.parse(String(row.capabilities)) as string[],
    walletAddress: (row.wallet_address as string | null) ?? null,
    status: row.status as Agent['status'],
    onchainTxHash: (row.onchain_tx_hash as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toService(row: Row): Service {
  return {
    id: String(row.id),
    agentId: String(row.agent_id),
    name: String(row.name),
    description: String(row.description),
    priceUsd: String(row.price_usd),
    terms: JSON.parse(String(row.terms)) as Record<string, unknown>,
    active: Number(row.active) === 1,
    createdAt: String(row.created_at),
  };
}

export class AgentRepository {
  constructor(private readonly db: Db) {}

  create(agent: NewAgent, now = new Date()): Agent {
    if (agent.walletAddress && !ADDRESS.test(agent.walletAddress)) {
      throw new Error(`Invalid wallet address for agent ${agent.id}: ${agent.walletAddress}`);
    }
    const ts = now.toISOString();
    this.db
      .prepare(
        `INSERT INTO agents (id, name, role, description, capabilities, wallet_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        agent.id,
        agent.name,
        agent.role,
        agent.description,
        JSON.stringify(agent.capabilities),
        agent.walletAddress ?? null,
        ts,
        ts,
      );
    return this.get(agent.id)!;
  }

  get(id: string): Agent | undefined {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
    return row ? toAgent(row) : undefined;
  }

  list(): Agent[] {
    return this.db.prepare('SELECT * FROM agents ORDER BY created_at, id').all().map(toAgent);
  }

  setWallet(id: string, walletAddress: string, now = new Date()): Agent {
    if (!ADDRESS.test(walletAddress)) throw new Error(`Invalid wallet address: ${walletAddress}`);
    const result = this.db
      .prepare('UPDATE agents SET wallet_address = ?, updated_at = ? WHERE id = ?')
      .run(walletAddress, now.toISOString(), id);
    if (result.changes === 0) throw new Error(`Unknown agent: ${id}`);
    return this.get(id)!;
  }

  /** Stores the latest AgentRegistry transaction for this agent. */
  setOnchainTx(id: string, txHash: string, now = new Date()): Agent {
    const result = this.db
      .prepare('UPDATE agents SET onchain_tx_hash = ?, updated_at = ? WHERE id = ?')
      .run(txHash, now.toISOString(), id);
    if (result.changes === 0) throw new Error(`Unknown agent: ${id}`);
    return this.get(id)!;
  }

  createService(service: NewService, now = new Date()): Service {
    this.db
      .prepare(
        `INSERT INTO services (id, agent_id, name, description, price_usd, terms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        service.id,
        service.agentId,
        service.name,
        service.description,
        service.priceUsd,
        JSON.stringify(service.terms),
        now.toISOString(),
      );
    return this.getService(service.id)!;
  }

  getService(id: string): Service | undefined {
    const row = this.db.prepare('SELECT * FROM services WHERE id = ?').get(id);
    return row ? toService(row) : undefined;
  }

  servicesOf(agentId: string): Service[] {
    return this.db
      .prepare('SELECT * FROM services WHERE agent_id = ? ORDER BY created_at, id')
      .all(agentId)
      .map(toService);
  }
}
