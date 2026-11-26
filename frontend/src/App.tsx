import { useEffect, useState } from 'react';

type Health = {
  status: string;
  service: string;
  version: string;
  time: string;
  hspMerchantNameSet: boolean;
};

type State =
  { kind: 'loading' } | { kind: 'ok'; health: Health } | { kind: 'error'; message: string };

/**
 * Foundation screen: proves the frontend reaches the backend through the Vite proxy.
 * It shows only what the backend actually returns; the real dashboard replaces it later.
 */
export default function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Backend answered HTTP ${response.status}`);
        setState({ kind: 'ok', health: (await response.json()) as Health });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: 'error',
          message: error instanceof Error ? error.message : 'Unknown error',
        });
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <h1>AgentPay HSP</h1>
      <p className="muted">Agent-to-agent payments through HSP, receipts on HSK Chain.</p>

      <section className="card" aria-live="polite">
        <h2>Backend</h2>
        {state.kind === 'loading' && <p>Checking…</p>}
        {state.kind === 'error' && (
          <p className="bad">
            Not reachable: {state.message}. Start it with <code>npm run dev:backend</code>.
          </p>
        )}
        {state.kind === 'ok' && (
          <dl>
            <dt>Status</dt>
            <dd className="good">{state.health.status}</dd>
            <dt>Version</dt>
            <dd>{state.health.version}</dd>
            <dt>HSP team name configured</dt>
            <dd>{state.health.hspMerchantNameSet ? 'yes' : 'no'}</dd>
            <dt>Server time</dt>
            <dd>{new Date(state.health.time).toLocaleString()}</dd>
          </dl>
        )}
      </section>
    </main>
  );
}
