/**
 * Networks we can independently verify settlements on. Chain ids and token tables come
 * from HSP's docs (onboarding page); RPCs are public endpoints and can be overridden.
 * A settlement on a chain not listed here is reported as "cannot verify", never as verified.
 */
export type NetworkInfo = { chainId: number; name: string; rpcUrl: string; explorer: string };

export function knownNetworks(
  overrides: { sepoliaRpc?: string; hskTestnetRpc?: string; hskMainnetRpc?: string } = {},
) {
  const list: NetworkInfo[] = [
    {
      chainId: 11155111,
      name: 'Ethereum Sepolia',
      rpcUrl: overrides.sepoliaRpc ?? 'https://ethereum-sepolia-rpc.publicnode.com',
      explorer: 'https://sepolia.etherscan.io',
    },
    {
      chainId: 84532,
      name: 'Base Sepolia',
      rpcUrl: 'https://sepolia.base.org',
      explorer: 'https://sepolia.basescan.org',
    },
    {
      chainId: 421614,
      name: 'Arbitrum Sepolia',
      rpcUrl: 'https://sepolia-rollup.arbitrum.io/rpc',
      explorer: 'https://sepolia.arbiscan.io',
    },
    {
      chainId: 133,
      name: 'HSK Chain Testnet',
      rpcUrl: overrides.hskTestnetRpc ?? 'https://testnet.hsk.xyz',
      explorer: 'https://testnet-explorer.hsk.xyz',
    },
    {
      chainId: 177,
      name: 'HSK Chain',
      rpcUrl: overrides.hskMainnetRpc ?? 'https://mainnet.hsk.xyz',
      explorer: 'https://hsk.blockscout.com',
    },
  ];
  return new Map(list.map((n) => [n.chainId, n]));
}

export function txUrl(network: NetworkInfo, txHash: string): string {
  return `${network.explorer}/tx/${txHash}`;
}
