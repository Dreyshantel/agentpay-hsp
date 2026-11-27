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
import type { NetworkInfo } from './networks.ts';

/** The two SettlementLedger functions we use, matching contracts/contracts/SettlementLedger.sol. */
export const settlementLedgerAbi = parseAbi([
  'function record(string paymentRequestId, (bytes32 cartHash, bytes32 payerAgentId, bytes32 payeeAgentId, address payer, address payee, address token, uint256 amountRaw, uint256 settlementChainId, bytes32 settlementTxHash, uint64 recordedAt) receipt)',
  'function isRecorded(string paymentRequestId) view returns (bool)',
]);

export type LedgerReceipt = {
  paymentRequestId: string;
  cartHash: string;
  payerAgentId: string;
  payeeAgentId: string;
  payer: string;
  payee: string;
  token: string;
  amountRaw: string;
  settlementChainId: number;
  settlementTxHash: string;
};

/** Agent ids on-chain are keccak256 of the agent's id string, as in AgentRegistry. */
export function agentKey(agentId: string): Hex {
  return keccak256(toHex(agentId));
}

/** HSP's cart_hash is 64 hex chars; anything else is hashed so it still fits bytes32. */
export function cartHashBytes(cartHash: string): Hex {
  const clean = cartHash.startsWith('0x') ? cartHash.slice(2) : cartHash;
  return /^[0-9a-fA-F]{64}$/.test(clean) ? (`0x${clean}` as Hex) : keccak256(toHex(cartHash));
}

/** Minimal contract access the writer needs; real viem clients in production, stubs in tests. */
export type LedgerChain = {
  isRecorded: (paymentRequestId: string) => Promise<boolean>;
  record: (paymentRequestId: string, receipt: ContractReceipt) => Promise<Hash>;
  waitForSuccess: (hash: Hash) => Promise<void>;
};

export type ContractReceipt = ReturnType<typeof toContractReceipt>;

export function toContractReceipt(r: LedgerReceipt) {
  return {
    cartHash: cartHashBytes(r.cartHash),
    payerAgentId: agentKey(r.payerAgentId),
    payeeAgentId: agentKey(r.payeeAgentId),
    payer: r.payer as Address,
    payee: r.payee as Address,
    token: r.token as Address,
    amountRaw: BigInt(r.amountRaw),
    settlementChainId: BigInt(r.settlementChainId),
    settlementTxHash: r.settlementTxHash as Hex,
    recordedAt: 0n, // set by the contract
  };
}

/** Writes one receipt per HSP payment. Idempotent: an already-recorded payment is skipped. */
export class LedgerWriter {
  constructor(
    private readonly chain: LedgerChain,
    readonly network: NetworkInfo,
    readonly address: string,
  ) {}

  async record(receipt: LedgerReceipt): Promise<{ txHash: Hash | null; alreadyRecorded: boolean }> {
    if (await this.chain.isRecorded(receipt.paymentRequestId))
      return { txHash: null, alreadyRecorded: true };
    const txHash = await this.chain.record(receipt.paymentRequestId, toContractReceipt(receipt));
    await this.chain.waitForSuccess(txHash);
    return { txHash, alreadyRecorded: false };
  }
}

/** Builds a writer for the real contract using the ledger key from .env. */
export function createLedgerWriter(options: {
  network: NetworkInfo;
  privateKey: Hex;
  address: Address;
}): LedgerWriter {
  const chain = {
    id: options.network.chainId,
    name: options.network.name,
    nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 },
    rpcUrls: { default: { http: [options.network.rpcUrl] } },
  } as const;
  const account = privateKeyToAccount(options.privateKey);
  const publicClient = createPublicClient({ chain, transport: http() });
  const walletClient = createWalletClient({ chain, account, transport: http() });

  return new LedgerWriter(
    {
      isRecorded: (id) =>
        publicClient.readContract({
          address: options.address,
          abi: settlementLedgerAbi,
          functionName: 'isRecorded',
          args: [id],
        }),
      record: async (id, receipt) => {
        const { request } = await publicClient.simulateContract({
          account,
          address: options.address,
          abi: settlementLedgerAbi,
          functionName: 'record',
          args: [id, receipt],
        });
        return walletClient.writeContract(request);
      },
      waitForSuccess: async (hash) => {
        const r = await publicClient.waitForTransactionReceipt({ hash });
        if (r.status !== 'success') throw new Error(`Ledger transaction ${hash} reverted`);
      },
    },
    options.network,
    options.address,
  );
}

/** Reads the SettlementLedger address from contracts/deployments/<chainId>.json. */
export function ledgerAddressFromDeployments(file: string): Address | undefined {
  try {
    const json = JSON.parse(readFileSync(file, 'utf8')) as {
      contracts?: { SettlementLedger?: { address?: string } };
    };
    const address = json.contracts?.SettlementLedger?.address;
    return address && /^0x[0-9a-fA-F]{40}$/.test(address) ? (address as Address) : undefined;
  } catch {
    return undefined;
  }
}
