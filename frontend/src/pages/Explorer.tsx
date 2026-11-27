import { api } from '../api.ts';
import { explorerTx, go, Hex, Notice, StateTag, time, useData } from '../lib.tsx';

const ON_CHAIN = ['SUBMITTED', 'PENDING_CONFIRMATION', 'SAFE', 'CONFIRMED', 'SETTLED', 'FAILED'];

export function Explorer() {
  const payments = useData(api.payments, [], 5_000);
  const system = useData(api.system, [], 30_000);
  const rows = payments.data?.filter((p) => ON_CHAIN.includes(p.state)) ?? [];
  const networkName = (id: number | null) =>
    system.data?.networks.find((n) => n.chainId === id)?.name ?? (id ? `Chain ${id}` : '—');

  return (
    <div className="page">
      <h1>Settlement explorer</h1>
      <p className="lede">
        Payments that reached HSP's Gateway, with the on-chain transfer and the receipt recorded in
        SettlementLedger
        {system.data?.ledger && (
          <>
            {' '}
            at{' '}
            <Hex
              value={system.data.ledger.address}
              href={`${system.data.ledger.network.explorer}/address/${system.data.ledger.address}`}
            />{' '}
            on {system.data.ledger.network.name}
          </>
        )}
        .
      </p>
      {payments.error && <Notice tone="bad">{payments.error}</Notice>}
      {payments.data && rows.length === 0 && (
        <p className="empty">Nothing on-chain yet. Submitted payments appear here.</p>
      )}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Submitted</th>
                <th scope="col">Status</th>
                <th scope="col">Amount</th>
                <th scope="col">Network</th>
                <th scope="col">Settlement tx</th>
                <th scope="col">Ledger receipt</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button type="button" className="link" onClick={() => go(`payments/${p.id}`)}>
                      {time(p.updatedAt)}
                    </button>
                  </td>
                  <td>
                    <StateTag state={p.state} />
                  </td>
                  <td className="num">${p.amountUsd}</td>
                  <td>{networkName(p.tokenChainId)}</td>
                  <td>
                    <Hex
                      value={p.txHash}
                      href={explorerTx(system.data?.networks, p.tokenChainId, p.txHash)}
                    />
                  </td>
                  <td>
                    <Hex
                      value={p.ledgerTxHash}
                      href={explorerTx(
                        system.data?.networks,
                        system.data?.ledger?.network.chainId ?? null,
                        p.ledgerTxHash,
                      )}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
