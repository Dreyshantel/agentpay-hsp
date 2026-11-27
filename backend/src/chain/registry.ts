import { readFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Agent, Service } from '../db/agents.ts';
import { canonicalJson } from '../hsp/cart.ts';
import { agentKey } from './ledger.ts';
import type { NetworkInfo } from './networks.ts';

/**
 * On-chain agent identities in AgentRegistry (contracts/contracts/AgentRegistry.sol).
 *
 * Each seller publishes its receiving wallet and a hash of its payment terms on HSK Chain.
 * Before the buyer's Payment Agent pays, it reads that record and checks that the wallet
 * and terms the seller quoted off-chain are the ones it published on-chain. A mismatch
 * rejects the payment; an unregistered seller needs the user's review.
 */
export const agentRegistryAbi = parseAbi([
  'struct Agent { address owner; address wallet; bytes32 termsHash; string metadataURI; bool active; uint64 registeredAt; uint64 updatedAt; }',
  'function register(bytes32 agentId, address wallet, bytes32 termsHash, string metadataURI)',
  'function updateTerms(bytes32 agentId, bytes32 termsHash, string metadataURI)',
  'function updateWallet(bytes32 agentId, address wallet)',
  'function exists(bytes32 agentId) view returns (bool)',
  'function getAgent(bytes32 agentId) view returns (Agent)',
]);

/**
 * The terms hash an agent publishes: keccak256 of the canonical JSON of its active
 * services (id, price, terms), sorted by id. Anyone can recompute it from the terms the
 * agent sends in a conversation.
 */
export function agentTermsHash(
  services: Pick<Service, 'id' | 'priceUsd' | 'terms' | 'active'>[],
): Hex {
  const published = services
    .filter((s) => s.active)
    .map((s) => ({ id: s.id, priceUsd: s.priceUsd, terms: s.terms }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return keccak256(toHex(canonicalJson(published)));
}

export function agentMetadataUri(agentId: string): string {
  return `agentpay-hsp:agent/${agentId}`;
}

export type OnchainAgent = {
  owner: string;
  wallet: string;
  termsHash: string;
  active: boolean;
};

/** Minimal contract access; real viem clients in production, stubs in tests. */
export type RegistryChain = {
  read: (agentId: Hex) => Promise<OnchainAgent | null>;
  /** The address that sends writes, or null when no key is configured (read-only). */
  operator: string | null;
  register: (agentId: Hex, wallet: Address, termsHash: Hex, metadataURI: string) => Promise<Hash>;
  updateWallet: (agentId: Hex, wallet: Address) => Promise<Hash>;
  updateTerms: (agentId: Hex, termsHash: Hex, metadataURI: string) => Promise<Hash>;
  waitForSuccess: (hash: Hash) => Promise<void>;
};

export type RegistryStatus = {
  agentId: string;
  registered: boolean;
  inSync: boolean;
  onchain: OnchainAgent | null;
  expected: { wallet: string | null; termsHash: string };
  /** Plain-language differences between the app and the chain. Empty when in sync. */
  issues: string[];
};

/** How the buyer's check of a seller came out; feeds the policy decision. */
export type SellerCheck =
  | { outcome: 'verified'; reason: string }
  | { outcome: 'mismatch'; reason: string }
  | { outcome: 'unregistered'; reason: string }
  | { outcome: 'unavailable'; reason: string };

export class RegistryError extends Error {
  override name = 'RegistryError';
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export class AgentRegistryService {
  constructor(
    private readonly chain: RegistryChain,
    readonly network: NetworkInfo,
    readonly address: string,
  ) {}

  get writable(): boolean {
    return this.chain.operator !== null;
  }

  get operator(): string | null {
    return this.chain.operator;
  }

  async status(agent: Agent, services: Service[]): Promise<RegistryStatus> {
    const expected = { wallet: agent.walletAddress, termsHash: agentTermsHash(services) };
    const onchain = await this.chain.read(agentKey(agent.id));
    const issues: string[] = [];
    if (!onchain) {
      issues.push('Not registered on-chain');
    } else {
      if (!onchain.active) issues.push('Marked inactive on-chain');
      if (!agent.walletAddress) issues.push('No wallet set in the app');
      else if (!same(onchain.wallet, agent.walletAddress))
        issues.push(`On-chain wallet is ${onchain.wallet}, app wallet is ${agent.walletAddress}`);
      if (!same(onchain.termsHash, expected.termsHash))
        issues.push('On-chain terms hash differs from the terms published in the app');
    }
    return {
      agentId: agent.id,
      registered: Boolean(onchain),
      inSync: issues.length === 0,
      onchain,
      expected,
      issues,
    };
  }

  /**
   * Registers the agent, or updates its wallet and terms so the chain matches the app.
   * Returns the transactions sent (empty when already in sync).
   */
  async sync(
    agent: Agent,
    services: Service[],
  ): Promise<{ txHashes: Hash[]; status: RegistryStatus }> {
    if (!this.chain.operator)
      throw new RegistryError('Registry is read-only: set LEDGER_PRIVATE_KEY to register agents');
    if (!agent.walletAddress)
      throw new RegistryError(`${agent.name} has no wallet set; set it before registering`);

    const id = agentKey(agent.id);
    const wallet = agent.walletAddress as Address;
    const termsHash = agentTermsHash(services);
    const uri = agentMetadataUri(agent.id);
    const onchain = await this.chain.read(id);
    const sent: Hash[] = [];

    const send = async (tx: Promise<Hash>) => {
      const hash = await tx;
      await this.chain.waitForSuccess(hash);
      sent.push(hash);
    };

    if (!onchain) {
      await send(this.chain.register(id, wallet, termsHash, uri));
    } else {
      if (!same(onchain.owner, this.chain.operator))
        throw new RegistryError(
          `${agent.name} is registered by ${onchain.owner}, not this backend's key ${this.chain.operator}`,
        );
      if (!same(onchain.wallet, wallet)) await send(this.chain.updateWallet(id, wallet));
      if (!same(onchain.termsHash, termsHash))
        await send(this.chain.updateTerms(id, termsHash, uri));
    }
    return { txHashes: sent, status: await this.status(agent, services) };
  }

  /** The buyer's pre-payment check of a seller's quoted wallet and terms. Never throws. */
  async checkSeller(seller: Agent, services: Service[], quotedPayTo: string): Promise<SellerCheck> {
    let onchain: OnchainAgent | null;
    try {
      onchain = await this.chain.read(agentKey(seller.id));
    } catch (error) {
      return {
        outcome: 'unavailable',
        reason: `Could not read AgentRegistry on ${this.network.name}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!onchain)
      return {
        outcome: 'unregistered',
        reason: `${seller.name} is not registered in AgentRegistry on ${this.network.name}`,
      };
    if (!onchain.active)
      return { outcome: 'mismatch', reason: `${seller.name} is marked inactive on-chain` };
    if (!same(onchain.wallet, quotedPayTo))
      return {
        outcome: 'mismatch',
        reason: `Quoted pay_to ${quotedPayTo} is not ${seller.name}'s registered wallet ${onchain.wallet}`,
      };
    if (!same(onchain.termsHash, agentTermsHash(services)))
      return {
        outcome: 'mismatch',
        reason: `${seller.name}'s quoted terms do not match the terms hash it published on-chain`,
      };
    return {
      outcome: 'verified',
      reason: `Wallet and terms match ${seller.name}'s AgentRegistry record on ${this.network.name}`,
    };
  }
}

/** Builds the service for the real contract. Without a key it can only read. */
export function createAgentRegistry(options: {
  network: NetworkInfo;
  address: Address;
  privateKey?: Hex;
}): AgentRegistryService {
  const chain = {
    id: options.network.chainId,
    name: options.network.name,
    nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 },
    rpcUrls: { default: { http: [options.network.rpcUrl] } },
  } as const;
  const publicClient = createPublicClient({ chain, transport: http() });
  const account = options.privateKey ? privateKeyToAccount(options.privateKey) : undefined;
  const walletClient = account
    ? createWalletClient({ chain, account, transport: http() })
    : undefined;
  const address = options.address;

  const write = async (
    functionName: 'register' | 'updateWallet' | 'updateTerms',
    args: readonly unknown[],
  ): Promise<Hash> => {
    if (!account || !walletClient) throw new RegistryError('Registry is read-only');
    const { request } = await publicClient.simulateContract({
      account,
      address,
      abi: agentRegistryAbi,
      functionName,
      args: args as never,
    });
    return walletClient.writeContract(request);
  };

  return new AgentRegistryService(
    {
      operator: account?.address ?? null,
      read: async (agentId) => {
        const exists = await publicClient.readContract({
          address,
          abi: agentRegistryAbi,
          functionName: 'exists',
          args: [agentId],
        });
        if (!exists) return null;
        const a = await publicClient.readContract({
          address,
          abi: agentRegistryAbi,
          functionName: 'getAgent',
          args: [agentId],
        });
        return { owner: a.owner, wallet: a.wallet, termsHash: a.termsHash, active: a.active };
      },
      register: (agentId, wallet, termsHash, uri) =>
        write('register', [agentId, wallet, termsHash, uri]),
      updateWallet: (agentId, wallet) => write('updateWallet', [agentId, wallet]),
      updateTerms: (agentId, termsHash, uri) => write('updateTerms', [agentId, termsHash, uri]),
      waitForSuccess: async (hash) => {
        const r = await publicClient.waitForTransactionReceipt({ hash });
        if (r.status !== 'success')
          throw new RegistryError(`Registry transaction ${hash} reverted`);
      },
    },
    options.network,
    address,
  );
}

/** Reads the AgentRegistry address from contracts/deployments/<chainId>.json. */
export function registryAddressFromDeployments(file: string): Address | undefined {
  try {
    const json = JSON.parse(readFileSync(file, 'utf8')) as {
      contracts?: { AgentRegistry?: { address?: string } };
    };
    const address = json.contracts?.AgentRegistry?.address;
    return address && /^0x[0-9a-fA-F]{40}$/.test(address) ? (address as Address) : undefined;
  } catch {
    return undefined;
  }
}
