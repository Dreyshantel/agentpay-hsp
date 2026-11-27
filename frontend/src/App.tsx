import { useState } from 'react';
import { go, short, useRoute, useWallet, WalletProvider } from './lib.tsx';
import { Activity } from './pages/Activity.tsx';
import { Agents } from './pages/Agents.tsx';
import { Conversations } from './pages/Conversations.tsx';
import { Explorer } from './pages/Explorer.tsx';
import { Overview } from './pages/Overview.tsx';
import { Payments } from './pages/Payments.tsx';
import { Settings } from './pages/Settings.tsx';

const NAV = [
  { path: 'overview', label: 'Overview' },
  { path: 'agents', label: 'Agents' },
  { path: 'conversations', label: 'Conversations' },
  { path: 'payments', label: 'Payments' },
  { path: 'explorer', label: 'Settlements' },
  { path: 'activity', label: 'AI activity' },
  { path: 'settings', label: 'Settings' },
];

export default function App() {
  return (
    <WalletProvider>
      <Shell />
    </WalletProvider>
  );
}

function Shell() {
  const [section, id] = useRoute();
  const page = (() => {
    switch (section) {
      case 'agents':
        return <Agents />;
      case 'conversations':
        return <Conversations id={id} />;
      case 'payments':
        return <Payments id={id} />;
      case 'explorer':
        return <Explorer />;
      case 'activity':
        return <Activity />;
      case 'settings':
        return <Settings />;
      default:
        return <Overview />;
    }
  })();

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside className="side">
        <button type="button" className="brand" onClick={() => go('overview')}>
          <span className="brand-mark" aria-hidden />
          AgentPay
        </button>
        <nav aria-label="Sections">
          <ul>
            {NAV.map((item) => (
              <li key={item.path}>
                <a
                  href={`#/${item.path}`}
                  aria-current={
                    section === item.path || (!section && item.path === 'overview')
                      ? 'page'
                      : undefined
                  }
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="side-foot">Settled through HSP, recorded on HSK Chain</p>
      </aside>
      <div className="main-col">
        <header className="top">
          <WalletButton />
        </header>
        <main id="main" tabIndex={-1}>
          {page}
        </main>
      </div>
    </div>
  );
}

function WalletButton() {
  const { wallets, account, chainId, wallet, connectWallet, error } = useWallet();
  const [open, setOpen] = useState(false);
  if (account) {
    return (
      <p className="wallet-on" title={account}>
        <span className="dot-on" aria-hidden /> {wallet?.name}: {short(account, 4)} on chain{' '}
        {chainId}
      </p>
    );
  }
  return (
    <div className="wallet">
      {wallets.length === 0 ? (
        <p className="muted">No browser wallet found. Install Rabby to sign payments.</p>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() =>
              wallets.length === 1 ? void connectWallet(wallets[0]!) : setOpen(!open)
            }
          >
            Connect wallet
          </button>
          {open && (
            <ul className="wallet-menu">
              {wallets.map((w) => (
                <li key={w.rdns}>
                  <button
                    type="button"
                    onClick={() => void connectWallet(w).then(() => setOpen(false))}
                  >
                    <img src={w.icon} alt="" width={18} height={18} /> {w.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && <p className="bad small">{error}</p>}
    </div>
  );
}
