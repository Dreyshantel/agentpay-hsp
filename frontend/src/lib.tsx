import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, type Network, type PaymentState } from './api.ts';
import { connect, discoverWallets, type WalletInfo } from './wallet.ts';

/* ---------- data loading ---------- */

/** Loads data and optionally refreshes it every `refreshMs`. Errors are shown, never hidden. */
export function useData<T>(load: () => Promise<T>, deps: unknown[] = [], refreshMs?: number) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  // Keep the latest loader without making it a dependency (it is a new function every render).
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const key = JSON.stringify(deps);

  useEffect(() => {
    let alive = true;
    loadRef
      .current()
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(undefined);
      })
      .catch((e: unknown) => {
        if (alive) setError(describeError(e));
      });
    return () => {
      alive = false;
    };
  }, [key, tick]); // reload when the caller's deps change or reload() is called

  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs, reload]);

  return { data, error, reload };
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const hints: Record<string, string> = {
      hsp_not_allowlisted:
        'HSP has not allowlisted this computer’s IP yet. Update the HSP sheet with your current IP.',
      merchant_name_not_set:
        'Set HSP_MERCHANT_NAME (your team name) in .env and restart the backend.',
      quote_expired: 'The 5-minute quote expired. Prepare a new quote and sign again.',
      confirmation_mismatch:
        'The quote changed. Review the new recipient, payer and amount before continuing.',
    };
    return hints[error.code] ?? error.message;
  }
  if (error instanceof TypeError)
    return 'The backend is not reachable. Start it with npm run dev:backend.';
  return error instanceof Error ? error.message : String(error);
}

/* ---------- routing (hash based, no dependency) ---------- */

const readRoute = () => (window.location.hash.replace(/^#\/?/, '') || 'overview').split('/');

export function useRoute(): string[] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function go(path: string): void {
  window.location.hash = `/${path}`;
}

/* ---------- wallet context ---------- */

type WalletState = {
  wallets: WalletInfo[];
  wallet: WalletInfo | undefined;
  account: string | undefined;
  chainId: number | undefined;
  connectWallet: (w: WalletInfo) => Promise<void>;
  refreshChain: () => Promise<void>;
  error: string | undefined;
};

const WalletContext = createContext<WalletState | undefined>(undefined);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [wallet, setWallet] = useState<WalletInfo>();
  const [account, setAccount] = useState<string>();
  const [chainId, setChainId] = useState<number>();
  const [error, setError] = useState<string>();

  useEffect(() => discoverWallets(setWallets), []);

  const connectWallet = async (w: WalletInfo) => {
    try {
      const result = await connect(w);
      setWallet(w);
      setAccount(result.account);
      setChainId(result.chainId);
      setError(undefined);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const refreshChain = async () => {
    if (!wallet) return;
    const hex = (await wallet.provider.request({ method: 'eth_chainId' })) as string;
    setChainId(Number.parseInt(hex, 16));
  };

  return (
    <WalletContext.Provider
      value={{ wallets, wallet, account, chainId, connectWallet, refreshChain, error }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletState {
  const value = useContext(WalletContext);
  if (!value) throw new Error('useWallet outside WalletProvider');
  return value;
}

/* ---------- small display components ---------- */

export function short(value: string | null | undefined, keep = 6): string {
  if (!value) return '—';
  return value.length > keep * 2 + 2 ? `${value.slice(0, keep + 2)}…${value.slice(-keep)}` : value;
}

/** An address or hash in monospace, with copy and an optional explorer link. */
export function Hex({ value, href }: { value: string | null | undefined; href?: string }) {
  if (!value) return <span className="muted">—</span>;
  return (
    <span className="hex" title={value}>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer">
          {short(value)}
        </a>
      ) : (
        short(value)
      )}
      <button
        type="button"
        className="copy"
        onClick={() => void navigator.clipboard.writeText(value)}
        aria-label="Copy"
      >
        Copy
      </button>
    </span>
  );
}

export function explorerTx(
  networks: Network[] | undefined,
  chainId: number | null,
  tx: string | null,
): string | undefined {
  const n = networks?.find((x) => x.chainId === chainId);
  return n && tx ? `${n.explorer}/tx/${tx}` : undefined;
}

export function time(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const STATE_TONE: Record<PaymentState, 'neutral' | 'active' | 'attention' | 'good' | 'bad'> = {
  REQUESTED: 'neutral',
  TERMS_RECEIVED: 'neutral',
  PROPOSED: 'neutral',
  POLICY_REJECTED: 'bad',
  AWAITING_HUMAN: 'attention',
  APPROVED: 'active',
  ORDER_CREATED: 'active',
  PREPARED: 'attention',
  SIGNED: 'active',
  FINALIZED: 'attention',
  SUBMITTED: 'active',
  PENDING_CONFIRMATION: 'attention',
  SAFE: 'active',
  CONFIRMED: 'active',
  SETTLED: 'good',
  FAILED: 'bad',
  CANCELLED: 'bad',
};

const STATE_LABEL: Record<PaymentState, string> = {
  REQUESTED: 'Requested',
  TERMS_RECEIVED: 'Terms received',
  PROPOSED: 'Proposed',
  POLICY_REJECTED: 'Rejected by policy',
  AWAITING_HUMAN: 'Needs your review',
  APPROVED: 'Approved',
  ORDER_CREATED: 'Order created',
  PREPARED: 'Ready to sign',
  SIGNED: 'Signed',
  FINALIZED: 'Ready to submit',
  SUBMITTED: 'Submitted',
  PENDING_CONFIRMATION: 'Pending confirmation',
  SAFE: 'On-chain (safe)',
  CONFIRMED: 'Finalized on-chain',
  SETTLED: 'Settled',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export function StateTag({ state }: { state: PaymentState }) {
  return <span className={`tag tag-${STATE_TONE[state]}`}>{STATE_LABEL[state]}</span>;
}

/* ---------- the settlement rail ---------- */

const RAIL: { label: string; states: PaymentState[] }[] = [
  { label: 'Request', states: ['REQUESTED', 'TERMS_RECEIVED'] },
  { label: 'Policy', states: ['PROPOSED', 'AWAITING_HUMAN', 'POLICY_REJECTED'] },
  { label: 'Order', states: ['APPROVED', 'ORDER_CREATED'] },
  { label: 'Sign', states: ['PREPARED', 'SIGNED'] },
  { label: 'Submit', states: ['FINALIZED', 'SUBMITTED', 'PENDING_CONFIRMATION'] },
  { label: 'On-chain', states: ['SAFE', 'CONFIRMED'] },
  { label: 'Ledger', states: ['SETTLED'] },
];

/**
 * Where a payment is on its way from request to settlement. Stops before the current
 * station are done; a rejected, failed or cancelled payment shows where it stopped.
 */
export function Rail({ state, compact = false }: { state: PaymentState; compact?: boolean }) {
  const stopped = state === 'POLICY_REJECTED' || state === 'FAILED' || state === 'CANCELLED';
  const index = Math.max(
    0,
    RAIL.findIndex((s) => s.states.includes(state)),
  );
  return (
    <ol
      className={`rail${compact ? ' rail-compact' : ''}${stopped ? ' rail-stopped' : ''}`}
      aria-label={`Progress: ${STATE_LABEL[state]}`}
    >
      {RAIL.map((station, i) => {
        const status =
          state === 'SETTLED' || i < index
            ? 'done'
            : i === index
              ? stopped
                ? 'stopped'
                : 'current'
              : 'todo';
        return (
          <li
            key={station.label}
            className={`station station-${status}`}
            aria-current={status === 'current' ? 'step' : undefined}
          >
            <span className="dot" />
            {!compact && <span className="station-label">{station.label}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'bad' | 'good';
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}
