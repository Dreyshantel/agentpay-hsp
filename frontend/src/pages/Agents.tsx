import { useState } from 'react';
import { api, type Agent } from '../api.ts';
import { describeError, Hex, Notice, useData } from '../lib.tsx';

export function Agents() {
  const agents = useData(api.agents);
  return (
    <div className="page">
      <h1>Agents</h1>
      <p className="lede">
        Buyers pay through HSP within your policy. Sellers publish terms and deliver after
        settlement.
      </p>
      {agents.error && <Notice tone="bad">{agents.error}</Notice>}
      <div className="agent-grid">
        {agents.data?.map((agent) => (
          <AgentPanel key={agent.id} agent={agent} onSaved={agents.reload} />
        ))}
      </div>
    </div>
  );
}

function AgentPanel({ agent, onSaved }: { agent: Agent; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [wallet, setWallet] = useState(agent.walletAddress ?? '');
  const [error, setError] = useState<string>();

  async function save() {
    try {
      await api.setWallet(agent.id, wallet.trim());
      setEditing(false);
      setError(undefined);
      onSaved();
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <article className={`agent agent-${agent.role}`}>
      <header>
        <h2>{agent.name}</h2>
        <span className="role">{agent.role === 'buyer' ? 'Buyer' : 'Seller'}</span>
        <span className={agent.status === 'active' ? 'status-on' : 'status-off'}>
          {agent.status === 'active' ? 'Active' : 'Paused'}
        </span>
      </header>
      <p>{agent.description}</p>
      <dl className="facts">
        <dt>Wallet</dt>
        <dd>
          {editing ? (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <input
                value={wallet}
                onChange={(e) => setWallet(e.target.value)}
                aria-label={`${agent.name} wallet address`}
                placeholder="0x…"
              />
              <button type="submit">Save</button>
              <button type="button" className="quiet" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              {agent.walletAddress ? (
                <Hex value={agent.walletAddress} />
              ) : (
                <span className="warn">Not set: this agent cannot pay or be paid</span>
              )}
              <button type="button" className="link" onClick={() => setEditing(true)}>
                {agent.walletAddress ? 'Change' : 'Set wallet'}
              </button>
            </>
          )}
        </dd>
        <dt>Can</dt>
        <dd>{agent.capabilities.join(', ')}</dd>
      </dl>
      {error && <Notice tone="bad">{error}</Notice>}
      {agent.services.length > 0 && (
        <table className="services">
          <caption>Published services and terms</caption>
          <thead>
            <tr>
              <th scope="col">Service</th>
              <th scope="col">Price</th>
              <th scope="col">Offer valid</th>
              <th scope="col">Delivery</th>
            </tr>
          </thead>
          <tbody>
            {agent.services.map((s) => (
              <tr key={s.id}>
                <td>
                  <strong>{s.name}</strong>
                  <br />
                  <span className="muted">{s.description}</span>
                </td>
                <td className="num">${s.priceUsd}</td>
                <td>
                  {String((s.terms as { offerValidMinutes?: number }).offerValidMinutes ?? '—')} min
                </td>
                <td>{String((s.terms as { delivery?: string }).delivery ?? '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}
