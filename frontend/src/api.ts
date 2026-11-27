/** Typed client for the backend. Everything shown in the UI comes through here. */

export type PaymentState =
  | 'REQUESTED'
  | 'TERMS_RECEIVED'
  | 'PROPOSED'
  | 'POLICY_REJECTED'
  | 'AWAITING_HUMAN'
  | 'APPROVED'
  | 'ORDER_CREATED'
  | 'PREPARED'
  | 'SIGNED'
  | 'FINALIZED'
  | 'SUBMITTED'
  | 'PENDING_CONFIRMATION'
  | 'SAFE'
  | 'CONFIRMED'
  | 'SETTLED'
  | 'FAILED'
  | 'CANCELLED';

export type Service = {
  id: string;
  agentId: string;
  name: string;
  description: string;
  priceUsd: string;
  terms: Record<string, unknown>;
  active: boolean;
};

export type Agent = {
  id: string;
  name: string;
  role: 'buyer' | 'seller';
  description: string;
  capabilities: string[];
  walletAddress: string | null;
  status: 'active' | 'paused';
  services: Service[];
};

export type PolicyCheck = { rule: string; passed: boolean; reason: string };
export type PolicyDecision = {
  decision: 'approve' | 'reject' | 'needs_human';
  checks: PolicyCheck[];
  summary: string;
};

export type Payment = {
  id: string;
  conversationId: string;
  payerAgentId: string;
  payeeAgentId: string;
  serviceId: string;
  amountUsd: string;
  state: PaymentState;
  payTo: string | null;
  tokenChainId: number | null;
  tokenAddress: string | null;
  policy: PolicyDecision | null;
  hspFlowId: string | null;
  hspPaymentRequestId: string | null;
  hspStatus: string | null;
  cartHash: string | null;
  tokenTotalRaw: string | null;
  txHash: string | null;
  ledgerTxHash: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaymentEvent = {
  id: number;
  fromState: PaymentState | null;
  toState: PaymentState;
  detail: unknown;
  createdAt: string;
};

export type Message = {
  id: string;
  conversationId: string;
  fromAgentId: string;
  toAgentId: string;
  kind: 'request' | 'terms' | 'status' | 'delivery' | 'error';
  body: Record<string, unknown>;
  createdAt: string;
};

export type Conversation = {
  id: string;
  startedAt: string;
  lastAt: string;
  messages: Message[];
  payment: Payment | null;
};

export type AiDecision = {
  id: number;
  kind: string;
  model: string;
  input: string;
  output: unknown;
  createdAt: string;
};

export type PaymentOption = {
  network: string;
  chainId: number;
  contractAddress: string;
  coin: string;
  decimals: number;
  protocol: 'eip3009' | 'permit2';
};

export type Policy = {
  maxPerPaymentUsd: string;
  dailyLimitUsd: string;
  humanReviewAboveUsd: string;
  duplicateWindowMinutes: number;
  minTimeToExpiryMinutes: number;
};

export type Network = { chainId: number; name: string; rpcUrl: string; explorer: string };

export type HspStatus =
  | { state: 'not_connected' }
  | { state: 'connected'; connectedAt: string; tools: string[] }
  | { state: 'blocked'; checkedAt: string; message: string }
  | { state: 'error'; checkedAt: string; message: string };

export type SystemInfo = {
  hsp: HspStatus;
  merchantNameSet: boolean;
  ledger: { network: Network; address: string } | null;
  registry: { network: Network; address: string; writable: boolean } | null;
  networks: Network[];
  ai: { provider: string; model: string; enabled: boolean };
  paymentOption: PaymentOption | null;
};

export type RegistryStatus = {
  agentId: string;
  registered?: boolean;
  inSync?: boolean;
  onchain?: { owner: string; wallet: string; termsHash: string; active: boolean } | null;
  expected?: { wallet: string | null; termsHash: string };
  issues?: string[];
  /** Set when the chain could not be read for this agent. */
  error?: string;
};

export type RegistryInfo = {
  network: Network;
  address: string;
  writable: boolean;
  operator: string | null;
  agents: RegistryStatus[];
};

export type Stats = {
  totalPayments: number;
  settledPayments: number;
  pendingPayments: number;
  rejectedPayments: number;
  settledVolumeUsd: string;
};

export type Confirmation = { payTo: string; payer: string; tokenTotalRaw: string };
export type SignatureRequest = Confirmation & {
  paymentId: string;
  eip712: TypedData;
  quoteExpiresAt: string;
};
export type TypedData = {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
};

export type RequestOutcome = {
  conversationId: string;
  payment: Payment | null;
  outcome: 'approved' | 'needs_review' | 'rejected' | 'no_service';
  summary: string;
};

/** An error answer from the backend, with its stable code (e.g. "hsp_not_allowlisted"). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!response.ok) {
    const err = (json ?? {}) as { error?: string; message?: string };
    throw new ApiError(
      response.status,
      err.error ?? 'http_error',
      err.message ?? `HTTP ${response.status}`,
      json,
    );
  }
  return json as T;
}

export const api = {
  system: () => call<SystemInfo>('GET', '/system'),
  stats: () => call<Stats>('GET', '/stats'),
  agents: () => call<Agent[]>('GET', '/agents'),
  setWallet: (id: string, walletAddress: string) =>
    call<Agent>('PUT', `/agents/${id}/wallet`, { walletAddress }),
  registry: () => call<RegistryInfo>('GET', '/registry'),
  registerAgent: (id: string) =>
    call<{ txHashes: string[]; status: RegistryStatus }>('POST', `/agents/${id}/register`, {}),
  conversations: () => call<Conversation[]>('GET', '/conversations'),
  conversation: (id: string) =>
    call<Omit<Conversation, 'startedAt' | 'lastAt'>>('GET', `/conversations/${id}`),
  startRequest: (buyerAgentId: string, request: string) =>
    call<RequestOutcome>('POST', '/conversations', { buyerAgentId, request }),
  payments: () => call<Payment[]>('GET', '/payments'),
  payment: (id: string) => call<Payment & { events: PaymentEvent[] }>('GET', `/payments/${id}`),
  approveReview: (id: string) => call<Payment>('POST', `/payments/${id}/approve-review`, {}),
  cancel: (id: string) => call<Payment>('POST', `/payments/${id}/cancel`, {}),
  createOrder: (id: string, option: PaymentOption) =>
    call<Payment>('POST', `/payments/${id}/order`, { option }),
  prepare: (id: string, protocol: PaymentOption['protocol']) =>
    call<SignatureRequest>('POST', `/payments/${id}/prepare`, { protocol }),
  signature: (id: string, signature: string, confirmation: Confirmation) =>
    call<Payment>('POST', `/payments/${id}/signature`, { signature, confirmation }),
  finalize: (id: string) => call<Payment>('POST', `/payments/${id}/finalize`, {}),
  submit: (id: string, confirmation: Confirmation) =>
    call<Payment>('POST', `/payments/${id}/submit`, { confirmation }),
  query: (id: string) =>
    call<{ state: PaymentState; hspStatus: string | null }>('POST', `/payments/${id}/query`, {}),
  settle: (id: string) =>
    call<{ status: string; reason?: string }>('POST', `/payments/${id}/settle`, {}),
  deliver: (id: string) =>
    call<{ delivered: boolean; reason?: string }>('POST', `/payments/${id}/deliver`, {}),
  decisions: () => call<AiDecision[]>('GET', '/ai/decisions'),
  policy: () => call<Policy>('GET', '/settings/policy'),
  setPolicy: (policy: Policy) => call<Policy>('PUT', '/settings/policy', policy),
  setPaymentOption: (option: PaymentOption) =>
    call<{ option: PaymentOption }>('PUT', '/settings/payment-option', option),
  chainConfig: () => call<{ chainConfig: unknown }>('GET', '/hsp/chain-config'),
};
