import { useState } from 'react';
import { api, type PaymentOption, type Policy } from '../api.ts';
import { describeError, Notice, useData } from '../lib.tsx';

export function Settings() {
  return (
    <div className="page">
      <h1>Settings</h1>
      <PolicyForm />
      <PaymentOptionPicker />
    </div>
  );
}

function PolicyForm() {
  const policy = useData(api.policy);
  if (policy.error) return <Notice tone="bad">{policy.error}</Notice>;
  return policy.data ? <PolicyEditor initial={policy.data} /> : null;
}

function PolicyEditor({ initial }: { initial: Policy }) {
  const [form, setForm] = useState<Policy>(initial);
  const [message, setMessage] = useState<{ tone: 'good' | 'bad'; text: string }>();

  const field = (key: keyof Policy, label: string, hint: string, number = false) => (
    <label className="field">
      <span>{label}</span>
      <input
        inputMode="decimal"
        value={String(form[key])}
        onChange={(e) =>
          setForm({ ...form, [key]: number ? Number(e.target.value) : e.target.value })
        }
      />
      <small>{hint}</small>
    </label>
  );

  return (
    <section aria-labelledby="policy">
      <h2 id="policy">Spending policy</h2>
      <p className="muted">
        The deterministic rules every payment must pass. The AI cannot change them.
      </p>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          api
            .setPolicy(form)
            .then(() => setMessage({ tone: 'good', text: 'Policy saved.' }))
            .catch((err: unknown) => setMessage({ tone: 'bad', text: describeError(err) }));
        }}
      >
        {field('maxPerPaymentUsd', 'Maximum per payment (USD)', 'Anything above is rejected.')}
        {field('dailyLimitUsd', 'Daily limit (USD)', 'Total submitted per buyer per UTC day.')}
        {field(
          'humanReviewAboveUsd',
          'Review above (USD)',
          'Payments above this wait for your approval.',
        )}
        {field(
          'duplicateWindowMinutes',
          'Duplicate window (minutes)',
          'Same service and amount inside this window is blocked.',
          true,
        )}
        {field(
          'minTimeToExpiryMinutes',
          'Minimum offer time left (minutes)',
          'Time needed to approve and sign.',
          true,
        )}
        <div className="actions">
          <button className="primary" type="submit">
            Save policy
          </button>
        </div>
      </form>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
    </section>
  );
}

/** Finds token entries in HSP's get_chain_config without assuming its exact shape. */
function findOptions(config: unknown): PaymentOption[] {
  const out: PaymentOption[] = [];
  const walk = (node: unknown, network?: string, chainId?: number) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, network, chainId));
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    const net = typeof o.network === 'string' ? o.network : network;
    const chain =
      typeof o.chain_id === 'number'
        ? o.chain_id
        : typeof o.chainId === 'number'
          ? o.chainId
          : chainId;
    const address = o.address ?? o.contract_address;
    const protocol = o.payment_protocol ?? o.protocol;
    if (
      typeof address === 'string' &&
      typeof o.decimals === 'number' &&
      (protocol === 'eip3009' || protocol === 'permit2') &&
      net &&
      chain
    ) {
      out.push({
        network: net,
        chainId: chain,
        contractAddress: address,
        coin: String(o.symbol ?? o.coin ?? o.name ?? 'TOKEN'),
        decimals: o.decimals,
        protocol,
      });
    }
    Object.values(o).forEach((v) => walk(v, net, chain));
  };
  walk(config);
  return out;
}

function PaymentOptionPicker() {
  const system = useData(api.system, [], 10_000);
  const [config, setConfig] = useState<unknown>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const options = config === undefined ? [] : findOptions(config);
  const current = system.data?.paymentOption;

  return (
    <section aria-labelledby="hsp">
      <h2 id="hsp">HSP payment option</h2>
      <p className="muted">
        The network and token every payment uses. They must come from HSP's own{' '}
        <code>get_chain_config</code>, never typed from memory.
      </p>
      <p>
        Current:{' '}
        {current ? (
          <strong>
            {current.coin} on {current.network} (chain {current.chainId}, {current.protocol})
          </strong>
        ) : (
          <span className="warn">none selected</span>
        )}
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() =>
            api
              .chainConfig()
              .then((r) => {
                setConfig(r.chainConfig);
                setError(undefined);
              })
              .catch((e: unknown) => setError(describeError(e)))
          }
        >
          Load HSP chain config
        </button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {config !== undefined && (
        <>
          {options.length > 0 ? (
            <ul className="options">
              {options.map((o) => (
                <li key={`${o.chainId}-${o.contractAddress}`}>
                  <span>
                    <strong>{o.coin}</strong> on {o.network} (chain {o.chainId}), {o.decimals}{' '}
                    decimals, {o.protocol}
                    <br />
                    <span className="mono muted">{o.contractAddress}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      api
                        .setPaymentOption(o)
                        .then(() => {
                          setSaved(`${o.coin} on ${o.network} selected.`);
                          system.reload();
                        })
                        .catch((e: unknown) => setError(describeError(e)))
                    }
                  >
                    Use this
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Notice tone="info">
              No token entries could be read from HSP's response. Its raw data is shown below; send
              it to your developer.
            </Notice>
          )}
          {saved && <Notice tone="good">{saved}</Notice>}
          <details>
            <summary>HSP's raw response</summary>
            <pre className="payload">{JSON.stringify(config, null, 2)}</pre>
          </details>
        </>
      )}
    </section>
  );
}
