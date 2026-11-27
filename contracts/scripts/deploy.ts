/**
 * Deploys AgentRegistry and SettlementLedger to the network given by --network,
 * then writes the addresses to deployments/<chainId>.json for the backend to read.
 *
 *   npm run deploy:testnet -w contracts   # HSK Chain testnet (133)
 *   npm run deploy:mainnet -w contracts   # HSK Chain mainnet (177)
 *
 * Needs LEDGER_PRIVATE_KEY in the repo-root .env, funded with HSK for gas.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { network } from 'hardhat';
import { formatEther } from 'viem';

const EXPLORERS: Record<number, string> = {
  133: 'https://testnet-explorer.hsk.xyz',
  177: 'https://hsk.blockscout.com',
};

const { viem, networkName } = await network.create();
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
if (!deployer) throw new Error('No deployer account. Set LEDGER_PRIVATE_KEY in the root .env.');

const chainId = await publicClient.getChainId();
const explorer = EXPLORERS[chainId];
if (!explorer)
  throw new Error(`Refusing to deploy: chain ${chainId} is not HSK testnet or mainnet.`);

const address = deployer.account.address;
const balance = await publicClient.getBalance({ address });
console.log(`Network:  ${networkName} (chain ${chainId})`);
console.log(`Deployer: ${address}`);
console.log(`Balance:  ${formatEther(balance)} HSK`);
if (balance === 0n) throw new Error('Deployer has 0 HSK. Fund it from the faucet first.');

console.log('\nDeploying AgentRegistry…');
const registry = await viem.deployContract('AgentRegistry');
console.log(`  ${registry.address}`);

console.log('Deploying SettlementLedger…');
const ledger = await viem.deployContract('SettlementLedger', [address]);
console.log(`  ${ledger.address}`);

// Read back from the chain to prove the deployment is live, not just submitted.
const owner = await ledger.read.owner();
const isRecorder = await ledger.read.isRecorder([address]);
if (owner.toLowerCase() !== address.toLowerCase() || !isRecorder) {
  throw new Error('Post-deploy check failed: ledger owner/recorder is not the deployer.');
}

const record = {
  chainId,
  network: networkName,
  deployer: address,
  deployedAt: new Date().toISOString(),
  contracts: {
    AgentRegistry: {
      address: registry.address,
      explorer: `${explorer}/address/${registry.address}`,
    },
    SettlementLedger: {
      address: ledger.address,
      explorer: `${explorer}/address/${ledger.address}`,
    },
  },
};

await mkdir('deployments', { recursive: true });
const file = `deployments/${chainId}.json`;
await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);

console.log(`\nVerified on-chain: ledger owner and recorder = deployer.`);
console.log(`Saved ${file}`);
console.log(`AgentRegistry:    ${record.contracts.AgentRegistry.explorer}`);
console.log(`SettlementLedger: ${record.contracts.SettlementLedger.explorer}`);
