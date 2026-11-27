import { useState } from 'react';
import { api, type Agent, type RegistryInfo } from '../api.ts';
import { describeError, Hex, Notice, useData } from '../lib.tsx';

export function Agents() {
  const agents = useData(api.agents);
  const registry = useData(api.registry);
  const reload = () => {
    agents.reload();
    registry.reload();
  };
  return (
    <div className="page">
      <h1>Agents</h1>
      <p className="lede">
        Buyers pay through HSP within your policy. Sellers publish terms and deliver after
        settlement.
      </p>
      {agents.error && <Notice tone="bad">{agents.error}</Notice>}
      {registry.data ? (
        <p className="muted">
          Identities and terms are published in AgentRegistry on {registry.data.network.name} at{' '}
          <Hex
            value={registry.data.address}
            href={`${registry.data.network.explorer}/address/${registry.data.address}`}
          />
          . Before paying, the buyer checks the seller&apos;s wallet and terms against this record.
        </p>
      ) : (
        registry.error && (
          <Notice tone="info">On-chain registry unavailable: {registry.error}</Notice>
        )
      )}
      <div className="agent-grid">
        {agents.data?.map((agent) => (
          <AgentPanel key={agent.id} agent={agent} registry={registry.data} onSaved={reload} />
        ))}
      </div>
    </div>
  );
}

function AgentPanel({
  agent,
  registry,
  onSaved,
}: {
  agent: Agent;
  registry: RegistryInfo | undefined;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [registering, setRegistering] = useState(false);
  const onchain = registry?.agents.find((a) => a.agentId === agent.id);

  async function register() {
    setRegistering(true);
    try {
      await api.registerAgent(agent.id);
      setError(undefined);
      onSaved();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setRegistering(false);
    }
  }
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
        {registry && (
          <>
            <dt>On-chain</dt>
            <dd>
              {onchain?.error ? (
                <span className="warn">Could not read: {onchain.error}</span>
              ) : onchain?.inSync ? (
                <span className="status-on">Registered, wallet and terms match</span>
              ) : (
                <span className="warn">{onchain?.issues?.join('; ') ?? 'Unknown'}</span>
              )}
              {registry.writable && onchain && !onchain.error && !onchain.inSync && (
                <button
                  type="button"
                  className="link"
                  disabled={registering || !agent.walletAddress}
                  onClick={() => void register()}
                >
                  {registering
                    ? 'Sending…'
                    : onchain.registered
                      ? 'Update on-chain'
                      : `Register on ${registry.network.name}`}
                </button>
              )}
              {onchain?.expected && (
                <div className="muted">
                  Terms hash <Hex value={onchain.expected.termsHash} />
                </div>
              )}
            </dd>
          </>
        )}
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
