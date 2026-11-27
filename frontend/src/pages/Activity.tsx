import { useState } from 'react';
import { api, type AiDecision } from '../api.ts';
import { Notice, time, useData } from '../lib.tsx';

const KIND: Record<string, string> = {
  match_request: 'Matched a request to a service',
  read_terms: 'Read a seller’s terms',
};

export function Activity() {
  const decisions = useData(api.decisions, [], 5_000);
  return (
    <div className="page">
      <h1>AI activity</h1>
      <p className="lede">
        What the Payment Agent read and proposed. The model never approves or moves money: the
        policy engine and your wallet do.
      </p>
      {decisions.error && <Notice tone="bad">{decisions.error}</Notice>}
      {decisions.data?.length === 0 && (
        <p className="empty">No AI decisions yet. They appear when an agent handles a request.</p>
      )}
      <ol className="decisions">
        {decisions.data?.map((d) => (
          <Decision key={d.id} decision={d} />
        ))}
      </ol>
    </div>
  );
}

function Decision({ decision }: { decision: AiDecision }) {
  const [open, setOpen] = useState(false);
  const out = decision.output as {
    reason?: string;
    summary?: string;
    issues?: string[];
    serviceId?: string | null;
  };
  const fallback = decision.model.startsWith('rules');
  return (
    <li className={fallback ? 'decision fallback' : 'decision'}>
      <p className="msg-meta">
        <strong>{KIND[decision.kind] ?? decision.kind}</strong>, {time(decision.createdAt)}, by{' '}
        {fallback ? 'keyword rules (AI unavailable)' : decision.model}
      </p>
      <p>{out.summary ?? out.reason ?? ''}</p>
      {out.issues && out.issues.length > 0 && (
        <ul className="checks">
          {out.issues.map((i) => (
            <li key={i} className="fail">
              <span className="mark" aria-hidden>
                !
              </span>{' '}
              {i}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide input and output' : 'Show input and output'}
      </button>
      {open && (
        <pre className="payload">
          {JSON.stringify(
            { input: JSON.parse(decision.input) as unknown, output: decision.output },
            null,
            2,
          )}
        </pre>
      )}
    </li>
  );
}
