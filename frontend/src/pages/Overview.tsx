import { useState } from 'react';
import { api, type RequestOutcome } from '../api.ts';
import { describeError, go, Notice, Rail, StateTag, time, useData } from '../lib.tsx';

const EXAMPLES = [
  'What is the BTC price and 24h volume right now?',
  'Give me the latest news on stablecoins.',
];

export function Overview() {
  const system = useData(api.system, [], 10_000);
  const stats = useData(api.stats, [], 5_000);
  const payments = useData(api.payments, [], 5_000);
  const agents = useData(api.agents);

  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RequestOutcome>();
  const [error, setError] = useState<string>();

  const buyer = agents.data?.find((a) => a.role === 'buyer');
  const name = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id;

  async function send() {
    if (!buyer) return;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const outcome = await api.startRequest(buyer.id, request);
      setResult(outcome);
      payments.reload();
      stats.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  const s = system.data;
  return (
    <div className="page">
      <section className="composer" aria-labelledby="ask">
        <h1 id="ask">Ask the {buyer?.name ?? 'Research Agent'} to buy something</h1>
        <p className="lede">
          It finds a seller, reads their terms, checks your spending policy and prepares an HSP
          payment. Nothing is paid until you sign in your wallet.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            rows={2}
            placeholder={EXAMPLES[0]}
            aria-label="Request for the research agent"
          />
          <div className="composer-row">
            <div className="examples">
              {EXAMPLES.map((ex) => (
                <button type="button" className="chip" key={ex} onClick={() => setRequest(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            <button
              className="primary"
              type="submit"
              disabled={busy || request.trim().length < 3 || !buyer}
            >
              {busy ? 'Working…' : 'Send request'}
            </button>
          </div>
        </form>
        {error && <Notice tone="bad">{error}</Notice>}
        {result && (
          <Notice
            tone={
              result.outcome === 'approved'
                ? 'good'
                : result.outcome === 'rejected'
                  ? 'bad'
                  : 'info'
            }
          >
            <p>{result.summary}</p>
            {result.payment && (
              <button
                type="button"
                className="link"
                onClick={() => go(`payments/${result.payment!.id}`)}
              >
                Open the payment
              </button>
            )}
          </Notice>
        )}
      </section>

      <section aria-labelledby="readiness">
        <h2 id="readiness">Readiness</h2>
        {system.error && <Notice tone="bad">{system.error}</Notice>}
        {s && (
          <dl className="readiness">
            <div>
              <dt>HSP</dt>
              <dd
                className={
                  s.hsp.state === 'connected' ? 'ok' : s.hsp.state === 'not_connected' ? '' : 'warn'
                }
              >
                {s.hsp.state === 'connected'
                  ? `Connected, ${s.hsp.tools.length} tools`
                  : s.hsp.state === 'not_connected'
                    ? 'Not connected yet'
                    : s.hsp.state === 'blocked'
                      ? 'Blocked: IP not allowlisted'
                      : `Error: ${s.hsp.message}`}
              </dd>
            </div>
            <div>
              <dt>Team name</dt>
              <dd className={s.merchantNameSet ? 'ok' : 'warn'}>
                {s.merchantNameSet ? 'Set' : 'Missing in .env'}
              </dd>
            </div>
            <div>
              <dt>Payment option</dt>
              <dd className={s.paymentOption ? 'ok' : 'warn'}>
                {s.paymentOption
                  ? `${s.paymentOption.coin} on ${s.paymentOption.network}`
                  : 'Choose one in Settings'}
              </dd>
            </div>
            <div>
              <dt>Ledger</dt>
              <dd className={s.ledger ? 'ok' : 'warn'}>
                {s.ledger ? s.ledger.network.name : 'Not configured'}
              </dd>
            </div>
            <div>
              <dt>AI</dt>
              <dd className={s.ai.enabled ? 'ok' : 'warn'}>
                {s.ai.enabled ? `${s.ai.model} (${s.ai.provider})` : 'Off: keyword rules'}
              </dd>
            </div>
          </dl>
        )}
      </section>

      <section aria-labelledby="recent">
        <div className="section-head">
          <h2 id="recent">Recent payments</h2>
          {stats.data && (
            <p className="muted">
              {stats.data.settledPayments} settled (${stats.data.settledVolumeUsd}),{' '}
              {stats.data.pendingPayments} in progress, {stats.data.rejectedPayments} rejected
            </p>
          )}
        </div>
        {payments.data?.length === 0 && (
          <p className="empty">No payments yet. Send a request above to start one.</p>
        )}
        <ul className="payment-list">
          {payments.data?.slice(0, 8).map((p) => (
            <li key={p.id}>
              <button type="button" className="payment-row" onClick={() => go(`payments/${p.id}`)}>
                <span className="who">
                  {name(p.payerAgentId)} pays {name(p.payeeAgentId)}
                </span>
                <span className="amount">${p.amountUsd}</span>
                <StateTag state={p.state} />
                <Rail state={p.state} compact />
                <span className="muted when">{time(p.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
