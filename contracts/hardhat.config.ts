import { config as loadEnv } from 'dotenv';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

// Read the repo-root .env so the deploy key lives in one place (never committed).
loadEnv({ path: '../.env', quiet: true });

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    version: '0.8.28',
    // Optional: point at a local solc (e.g. on a network that blocks the compiler download).
    // Leave SOLC_PATH unset normally; Hardhat downloads the official compiler itself.
    ...(process.env.SOLC_PATH ? { path: process.env.SOLC_PATH } : {}),
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // "paris" avoids newer opcodes (e.g. PUSH0), so the bytecode runs on any EVM chain.
      evmVersion: 'paris',
    },
  },
  networks: {
    hskTestnet: {
      type: 'http',
      chainType: 'generic',
      chainId: 133,
      url: configVariable('HSK_TESTNET_RPC'),
      accounts: [configVariable('LEDGER_PRIVATE_KEY')],
    },
    hskMainnet: {
      type: 'http',
      chainType: 'generic',
      chainId: 177,
      url: configVariable('HSK_MAINNET_RPC'),
      accounts: [configVariable('LEDGER_PRIVATE_KEY')],
    },
  },
});
