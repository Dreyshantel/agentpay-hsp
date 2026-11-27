import type { Confirmation, PaymentOption, TypedData } from './api.ts';

/**
 * Browser-wallet access through EIP-6963 (multi-wallet discovery) and EIP-1193.
 * Rabby is preferred when present; any compliant wallet works. The private key never
 * leaves the wallet: we only ask it to sign typed data the user can read first.
 */

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };
export type WalletInfo = { name: string; rdns: string; icon: string; provider: Eip1193 };

const found = new Map<string, WalletInfo>();
let listening = false;

/** Discovers installed wallets (Rabby, MetaMask, ...). */
export function discoverWallets(onChange: (wallets: WalletInfo[]) => void): void {
  if (!listening) {
    window.addEventListener('eip6963:announceProvider', (event) => {
      const detail = (
        event as CustomEvent<{
          info: { name: string; rdns: string; icon: string };
          provider: Eip1193;
        }>
      ).detail;
      found.set(detail.info.rdns, { ...detail.info, provider: detail.provider });
      onChange(sorted());
    });
    listening = true;
  }
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  onChange(sorted());
}

function sorted(): WalletInfo[] {
  return [...found.values()].sort(
    (a, b) => Number(b.rdns === 'io.rabby') - Number(a.rdns === 'io.rabby'),
  );
}

export async function connect(wallet: WalletInfo): Promise<{ account: string; chainId: number }> {
  const accounts = (await wallet.provider.request({ method: 'eth_requestAccounts' })) as string[];
  const chainHex = (await wallet.provider.request({ method: 'eth_chainId' })) as string;
  if (!accounts[0]) throw new Error('The wallet returned no account');
  return { account: accounts[0], chainId: Number.parseInt(chainHex, 16) };
}

export async function switchChain(wallet: WalletInfo, chainId: number): Promise<void> {
  await wallet.provider.request({
    method: 'wallet_switchEthereumChain',
    params: [{ chainId: `0x${chainId.toString(16)}` }],
  });
}

/** Reads an ERC-20 balance through the wallet's own RPC (wallet must be on that chain). */
export async function tokenBalance(
  wallet: WalletInfo,
  token: string,
  owner: string,
): Promise<bigint> {
  const data = `0x70a08231${owner.slice(2).toLowerCase().padStart(64, '0')}`;
  const result = (await wallet.provider.request({
    method: 'eth_call',
    params: [{ to: token, data }, 'latest'],
  })) as string;
  return BigInt(result);
}

/**
 * Checks the typed data HSP asked us to sign against what the user approved, before the
 * wallet ever sees it. Returns a list of problems (empty = safe to sign).
 */
export function checkTypedData(
  typed: TypedData,
  approved: Confirmation,
  option: PaymentOption | null,
): string[] {
  const problems: string[] = [];
  const domainChain = Number(typed.domain.chainId);
  if (option && domainChain !== option.chainId)
    problems.push(`Signature is for chain ${domainChain}, not ${option.chainId}`);
  const verifying = String(typed.domain.verifyingContract ?? '');
  if (
    option &&
    typed.primaryType === 'TransferWithAuthorization' &&
    verifying.toLowerCase() !== option.contractAddress.toLowerCase()
  ) {
    problems.push(`Token contract ${verifying} is not the selected ${option.coin} contract`);
  }
  if (typed.primaryType === 'TransferWithAuthorization') {
    const m = typed.message;
    if (String(m.to).toLowerCase() !== approved.payTo.toLowerCase())
      problems.push(`Pays ${String(m.to)}, not ${approved.payTo}`);
    if (String(m.from).toLowerCase() !== approved.payer.toLowerCase())
      problems.push(`Paid from ${String(m.from)}, not ${approved.payer}`);
    if (String(m.value) !== approved.tokenTotalRaw)
      problems.push(`Amount ${String(m.value)} differs from ${approved.tokenTotalRaw}`);
  }
  return problems;
}

/**
 * Signs HSP's EIP-712 data exactly as returned. Wallets require an EIP712Domain entry in
 * `types`; if HSP's data omits it, we add one listing the domain's own fields. That does
 * not change what is signed: the domain separator is computed from the same fields.
 */
export async function signTypedData(
  wallet: WalletInfo,
  account: string,
  typed: TypedData,
): Promise<string> {
  const order = ['name', 'version', 'chainId', 'verifyingContract', 'salt'] as const;
  const kinds: Record<(typeof order)[number], string> = {
    name: 'string',
    version: 'string',
    chainId: 'uint256',
    verifyingContract: 'address',
    salt: 'bytes32',
  };
  const types = typed.types.EIP712Domain
    ? typed.types
    : {
        EIP712Domain: order
          .filter((k) => typed.domain[k] !== undefined)
          .map((k) => ({ name: k, type: kinds[k] })),
        ...typed.types,
      };
  const payload = JSON.stringify({ ...typed, types });
  return (await wallet.provider.request({
    method: 'eth_signTypedData_v4',
    params: [account, payload],
  })) as string;
}

/** Formats raw token units with the token's decimals, e.g. 500000 (6 decimals) -> "0.5". */
export function formatUnits(raw: string | bigint, decimals: number): string {
  const value = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
