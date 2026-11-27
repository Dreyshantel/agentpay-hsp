import { api, type Agent, type Message } from '../api.ts';
import { go, Notice, StateTag, time, useData } from '../lib.tsx';

export function Conversations({ id }: { id?: string }) {
  const conversations = useData(api.conversations, [], 5_000);
  const agents = useData(api.agents);
  const selected = conversations.data?.find((c) => c.id === id) ?? conversations.data?.[0];

  return (
    <div className="page">
      <h1>Conversations</h1>
      <p className="lede">Every request, quote, decision and delivery exchanged between agents.</p>
      {conversations.error && <Notice tone="bad">{conversations.error}</Notice>}
      {conversations.data?.length === 0 && (
        <p className="empty">No conversations yet. Start one from the Overview.</p>
      )}
      {selected && (
        <div className="split">
          <nav aria-label="Conversations" className="split-list">
            <ul>
              {conversations.data!.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={c.id === selected.id ? 'selected' : ''}
                    onClick={() => go(`conversations/${c.id}`)}
                  >
                    <span>
                      {String(
                        c.messages.find((m) => m.kind === 'request')?.body.request ?? 'Request',
                      )}
                    </span>
                    <span className="muted">{time(c.startedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <section className="thread" aria-label="Messages">
            {selected.payment && (
              <p className="thread-payment">
                Payment: <StateTag state={selected.payment.state} />{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => go(`payments/${selected.payment!.id}`)}
                >
                  Open
                </button>
              </p>
            )}
            <ol>
              {selected.messages.map((m) => (
                <MessageItem key={m.id} message={m} agents={agents.data ?? []} />
              ))}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}

function MessageItem({ message, agents }: { message: Message; agents: Agent[] }) {
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  const from = agents.find((a) => a.id === message.fromAgentId);
  const b = message.body;
  return (
    <li className={`msg msg-${from?.role ?? 'buyer'} msg-${message.kind}`}>
      <p className="msg-meta">
        <strong>{name(message.fromAgentId)}</strong> to {name(message.toAgentId)},{' '}
        {time(message.createdAt)}
      </p>
      {message.kind === 'request' && (
        <>
          <p className="msg-text">{String(b.request)}</p>
          <p className="muted">
            Matched to {String(b.serviceId)} by{' '}
            {b.matchedBy === 'ai' ? 'the local AI' : 'keyword rules (AI unavailable)'}:{' '}
            {String(b.reason)}
          </p>
        </>
      )}
      {message.kind === 'terms' && (
        <>
          <p className="msg-text">
            Terms for {String(b.serviceId)}: $
            {String((b.terms as { price?: { amount?: string } }).price?.amount)} USD via{' '}
            {String((b.terms as { settlement?: string }).settlement)}, offer valid until{' '}
            {time(String(b.expiresAt))}.
          </p>
          <p className="muted">Pay to {String(b.payTo)}</p>
        </>
      )}
      {message.kind === 'status' && <p className="msg-text">{String(b.summary)}</p>}
      {message.kind === 'delivery' && (
        <>
          <p className="msg-text">Delivered after settlement ({String(b.source)}):</p>
          <pre className="payload">{JSON.stringify(b.content, null, 2)}</pre>
        </>
      )}
      {message.kind === 'error' && <p className="msg-text bad">{String(b.error ?? b.summary)}</p>}
    </li>
  );
}
