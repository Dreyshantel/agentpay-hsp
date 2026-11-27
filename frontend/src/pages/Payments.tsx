import { useEffect, useState } from 'react';
import {
  api,
  type Confirmation,
  type Payment,
  type PaymentEvent,
  type SystemInfo,
  type TypedData,
} from '../api.ts';
import {
  describeError,
  explorerTx,
  go,
  Hex,
  Notice,
  Rail,
  StateTag,
  time,
  useData,
  useWallet,
} from '../lib.tsx';
import {
  checkTypedData,
  formatUnits,
  signTypedData,
  switchChain,
  tokenBalance,
} from '../wallet.ts';

export function Payments({ id }: { id?: string }) {
  if (id) return <PaymentDetail id={id} />;
  return <PaymentList />;
}

function PaymentList() {
  const payments = useData(api.payments, [], 5_000);
  const agents = useData(api.agents);
  const name = (agentId: string) => agents.data?.find((a) => a.id === agentId)?.name ?? agentId;
  return (
    <div className="page">
      <h1>Payments</h1>
      <p className="lede">
        Each payment moves from request to an on-chain settlement recorded on HSK Chain.
      </p>
      {payments.error && <Notice tone="bad">{payments.error}</Notice>}
      {payments.data?.length === 0 && <p className="empty">No payments yet.</p>}
      <ul className="payment-list">
        {payments.data?.map((p) => (
          <li key={p.id}>
            <button type="button" className="payment-row" onClick={() => go(`payments/${p.id}`)}>
              <span className="who">
                {name(p.payerAgentId)} pays {name(p.payeeAgentId)} for {p.serviceId}
              </span>
              <span className="amount">${p.amountUsd}</span>
              <StateTag state={p.state} />
              <Rail state={p.state} compact />
              <span className="muted when">{time(p.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Prepared = {
  eip712: TypedData;
  token_total_raw: string;
  quote_expires_at: string;
  pay_to?: string;
  payer?: string;
};

function PaymentDetail({ id }: { id: string }) {
  const payment = useData(() => api.payment(id), [id], 4_000);
  const system = useData(api.system, [], 10_000);
  const agents = useData(api.agents);
  const p = payment.data;
  if (payment.error)
    return (
      <div className="page">
        <Notice tone="bad">{payment.error}</Notice>
      </div>
    );
  if (!p)
    return (
      <div className="page">
        <p className="muted">Loading…</p>
      </div>
    );

  const name = (agentId: string) => agents.data?.find((a) => a.id === agentId)?.name ?? agentId;
  const payer = agents.data?.find((a) => a.id === p.payerAgentId)?.walletAddress ?? null;
  const preparedEvent = [...p.events].reverse().find((e) => e.toState === 'PREPARED');
  const prepared = (preparedEvent?.detail as { response?: Prepared } | undefined)?.response;
  const decimals =
    system.data?.paymentOption?.chainId === p.tokenChainId
      ? system.data?.paymentOption?.decimals
      : undefined;

  return (
    <div className="page">
      <button type="button" className="link back" onClick={() => go('payments')}>
        All payments
      </button>
      <header className="payment-head">
        <h1>
          {name(p.payerAgentId)} pays {name(p.payeeAgentId)} ${p.amountUsd}
        </h1>
        <StateTag state={p.state} />
      </header>
      <Rail state={p.state} />

      <div className="detail-grid">
        <section aria-labelledby="next">
          <h2 id="next">Next step</h2>
          <NextStep
            payment={p}
            prepared={prepared}
            payer={payer}
            system={system.data}
            decimals={decimals}
            onDone={payment.reload}
          />
          {p.error && !['SETTLED'].includes(p.state) && (
            <Notice tone="info">Last note: {p.error}</Notice>
          )}
        </section>

        <section aria-labelledby="facts">
          <h2 id="facts">Details</h2>
          <dl className="facts">
            <dt>Service</dt>
            <dd>{p.serviceId}</dd>
            <dt>Recipient</dt>
            <dd>
              <Hex value={p.payTo} />
            </dd>
            <dt>Payer</dt>
            <dd>
              <Hex value={payer} />
            </dd>
            <dt>HSP flow</dt>
            <dd>
              <Hex value={p.hspFlowId} />
            </dd>
            <dt>Payment request</dt>
            <dd>
              <Hex value={p.hspPaymentRequestId} />
            </dd>
            <dt>HSP status</dt>
            <dd>{p.hspStatus ?? '—'}</dd>
            <dt>Raw amount</dt>
            <dd>
              {p.tokenTotalRaw ? `${p.tokenTotalRaw} raw units` : '—'}
              {p.tokenTotalRaw && decimals !== undefined && (
                <span className="muted"> ({formatUnits(p.tokenTotalRaw, decimals)} tokens)</span>
              )}
            </dd>
            <dt>Settlement tx</dt>
            <dd>
              <Hex
                value={p.txHash}
                href={explorerTx(system.data?.networks, p.tokenChainId, p.txHash)}
              />
            </dd>
            <dt>Ledger receipt</dt>
            <dd>
              <Hex
                value={p.ledgerTxHash}
                href={explorerTx(
                  system.data?.networks,
                  system.data?.ledger?.network.chainId ?? null,
                  p.ledgerTxHash,
                )}
              />
            </dd>
          </dl>
          {p.policy && (
            <>
              <h3>Policy checks</h3>
              <p>{p.policy.summary}</p>
              <ul className="checks">
                {p.policy.checks.map((c, i) => (
                  <li key={i} className={c.passed ? 'pass' : 'fail'}>
                    <span className="mark" aria-hidden>
                      {c.passed ? '✓' : '✕'}
                    </span>
                    <span className="sr-only">{c.passed ? 'Passed' : 'Failed'}:</span> {c.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>

      <section aria-labelledby="trace">
        <h2 id="trace">Trace</h2>
        <ol className="trace">
          {p.events.map((e) => (
            <TraceItem key={e.id} event={e} />
          ))}
        </ol>
      </section>
    </div>
  );
}

function TraceItem({ event }: { event: PaymentEvent }) {
  const [open, setOpen] = useState(false);
  const hasDetail = Boolean(event.detail && Object.keys(event.detail as object).length > 0);
  return (
    <li>
      <span className="muted">{time(event.createdAt)}</span> <StateTag state={event.toState} />
      {hasDetail && (
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide data' : 'Show data'}
        </button>
      )}
      {open && <pre className="payload">{JSON.stringify(event.detail, null, 2)}</pre>}
    </li>
  );
}

function NextStep(props: {
  payment: Payment;
  prepared: Prepared | undefined;
  payer: string | null;
  system: SystemInfo | undefined;
  decimals: number | undefined;
  onDone: () => void;
}) {
  const { payment: p, prepared, payer, system, decimals, onDone } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Consent is tied to one exact step and quote: a new quote or step needs a new tick.
  const consentKey = `${p.state}:${prepared?.token_total_raw}:${prepared?.quote_expires_at}`;
  const [approvedFor, setApprovedFor] = useState<string>();
  const approved = approvedFor === consentKey;
  const setApproved = (value: boolean) => setApprovedFor(value ? consentKey : undefined);
  const wallet = useWallet();
  const option = system?.paymentOption ?? null;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onDone();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmation: Confirmation | undefined =
    p.payTo && payer && prepared
      ? { payTo: p.payTo, payer, tokenTotalRaw: prepared.token_total_raw }
      : undefined;
  const amountText = prepared
    ? `${prepared.token_total_raw} raw units${decimals !== undefined ? ` (${formatUnits(prepared.token_total_raw, decimals)} ${option?.coin ?? ''})` : ''}`
    : '';

  const errorBox = error && <Notice tone="bad">{error}</Notice>;
  const requote = (
    <button
      type="button"
      className="quiet"
      disabled={busy || !option}
      onClick={() => void run(() => api.prepare(p.id, option!.protocol))}
    >
      Get a new quote
    </button>
  );

  switch (p.state) {
    case 'AWAITING_HUMAN':
      return (
        <>
          <p>This payment is above your review threshold. Approve it to continue, or cancel it.</p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => api.approveReview(p.id))}
            >
              Approve payment
            </button>
            <button
              className="quiet"
              disabled={busy}
              onClick={() => void run(() => api.cancel(p.id))}
            >
              Cancel payment
            </button>
          </div>
          {errorBox}
        </>
      );
    case 'APPROVED':
      return (
        <>
          <p>Policy approved. Create the order with HSP to get a payment quote.</p>
          {!option && <Notice tone="info">Choose an HSP payment option in Settings first.</Notice>}
          <div className="actions">
            <button
              className="primary"
              disabled={busy || !option}
              onClick={() => void run(() => api.createOrder(p.id, option!))}
            >
              Create HSP order
            </button>
            <button
              className="quiet"
              disabled={busy}
              onClick={() => void run(() => api.cancel(p.id))}
            >
              Cancel payment
            </button>
          </div>
          {errorBox}
        </>
      );
    case 'ORDER_CREATED':
      return (
        <>
          <p>The order exists at HSP. Ask for a quote; it stays valid for 5 minutes.</p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy || !option}
              onClick={() => void run(() => api.prepare(p.id, option!.protocol))}
            >
              Get quote
            </button>
          </div>
          {errorBox}
        </>
      );
    case 'PREPARED': {
      if (!prepared || !confirmation)
        return <Notice tone="bad">The quote data is missing. Get a new quote.</Notice>;
      const problems = checkTypedData(prepared.eip712, confirmation, option);
      const accountOk = wallet.account?.toLowerCase() === payer?.toLowerCase();
      const sign = async () => {
        if (!wallet.wallet || !wallet.account)
          throw new Error('Connect your wallet first (top right).');
        const chainId = Number(prepared.eip712.domain.chainId);
        if (wallet.chainId !== chainId) {
          await switchChain(wallet.wallet, chainId);
          await wallet.refreshChain();
        }
        if (option) {
          const balance = await tokenBalance(wallet.wallet, option.contractAddress, wallet.account);
          if (balance < BigInt(prepared.token_total_raw)) {
            throw new Error(
              `The payer holds ${balance} raw units of ${option.coin}; ${prepared.token_total_raw} are needed. Fund it first.`,
            );
          }
        }
        const signature = await signTypedData(wallet.wallet, wallet.account, prepared.eip712);
        await api.signature(p.id, signature, confirmation);
      };
      return (
        <>
          <Countdown until={prepared.quote_expires_at} />
          <Approval confirmation={confirmation} amountText={amountText} />
          {problems.length > 0 && <Notice tone="bad">Do not sign: {problems.join('; ')}.</Notice>}
          {!wallet.account && (
            <Notice tone="info">Connect the payer wallet (top right) to sign.</Notice>
          )}
          {wallet.account && !accountOk && (
            <Notice tone="bad">
              The connected wallet is not the payer. Switch to {payer} in your wallet.
            </Notice>
          )}
          <label className="consent">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.target.checked)}
            />
            I approve this payment and want to sign it in my wallet.
          </label>
          <div className="actions">
            <button
              className="primary"
              disabled={busy || !approved || problems.length > 0 || !accountOk}
              onClick={() => void run(sign)}
            >
              Sign in wallet
            </button>
            {requote}
          </div>
          {errorBox}
        </>
      );
    }
    case 'SIGNED':
      return (
        <>
          <p>Signed. HSP now inserts your signature into the Payment Mandate.</p>
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => api.finalize(p.id))}
            >
              Finalize with HSP
            </button>
            {requote}
          </div>
          {errorBox}
        </>
      );
    case 'FINALIZED':
      if (!prepared || !confirmation)
        return <Notice tone="bad">The quote data is missing. Get a new quote.</Notice>;
      return (
        <>
          <Countdown until={prepared.quote_expires_at} />
          <p>
            Final check before HSP's Gateway sends the transfer on-chain. This cannot be undone.
          </p>
          <Approval confirmation={confirmation} amountText={amountText} />
          <label className="consent">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.target.checked)}
            />
            I confirm these values and want to submit the payment.
          </label>
          <div className="actions">
            <button
              className="primary"
              disabled={busy || !approved}
              onClick={() => void run(() => api.submit(p.id, confirmation))}
            >
              Submit payment
            </button>
            {requote}
          </div>
          {errorBox}
        </>
      );
    case 'SUBMITTED':
    case 'PENDING_CONFIRMATION':
      return (
        <>
          <p>
            {p.state === 'PENDING_CONFIRMATION'
              ? 'Pending confirmation for over 10 minutes. The backend keeps checking the same payment.'
              : 'Submitted. The backend checks HSP every 15 seconds; this is not final yet.'}
          </p>
          <div className="actions">
            <button disabled={busy} onClick={() => void run(() => api.query(p.id))}>
              Check status now
            </button>
          </div>
          {errorBox}
        </>
      );
    case 'SAFE':
    case 'CONFIRMED':
      return (
        <>
          <p>
            {p.state === 'SAFE'
              ? 'On-chain with half of the required confirmations. Not yet final.'
              : 'HSP reports final confirmation.'}{' '}
            The backend verifies the transfer itself, then records the receipt on HSK Chain.
          </p>
          <div className="actions">
            <button disabled={busy} onClick={() => void run(() => api.settle(p.id))}>
              Verify and record now
            </button>
          </div>
          {errorBox}
        </>
      );
    case 'SETTLED':
      return (
        <Notice tone="good">
          Settled: verified on-chain and recorded on HSK Chain. The seller has been told to deliver.
        </Notice>
      );
    case 'POLICY_REJECTED':
      return <Notice tone="bad">{p.policy?.summary ?? 'Rejected by policy.'}</Notice>;
    case 'FAILED':
      return <Notice tone="bad">Failed: {p.error ?? 'no reason given'}.</Notice>;
    case 'CANCELLED':
      return <Notice tone="info">Cancelled before any money moved.</Notice>;
    default:
      return <p className="muted">Working…</p>;
  }
}

function Approval({
  confirmation,
  amountText,
}: {
  confirmation: Confirmation;
  amountText: string;
}) {
  return (
    <dl className="approval">
      <dt>Recipient</dt>
      <dd className="mono">{confirmation.payTo}</dd>
      <dt>Payer</dt>
      <dd className="mono">{confirmation.payer}</dd>
      <dt>Amount</dt>
      <dd>{amountText}</dd>
    </dl>
  );
}

function Countdown({ until }: { until: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.floor((Date.parse(until) - now) / 1000));
  return (
    <p className={left < 60 ? 'countdown warn' : 'countdown'} aria-live="polite">
      {left > 0
        ? `Quote valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
        : 'Quote expired: get a new quote'}
    </p>
  );
}
