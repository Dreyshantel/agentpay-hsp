/**
 * Independently checks a deployment by reading the chain over RPC (no explorer needed).
 *
 *   npm run check:testnet -w contracts
 *   npm run check:mainnet -w contracts
 *
 * Reads addresses from deployments/<chainId>.json and confirms that:
 *   - both addresses hold contract bytecode,
 *   - the ledger's owner is the recorded deployer, and the deployer is a recorder,
 *   - both contracts answer their read functions.
 */
import { readFile } from 'node:fs/promises';
import { network } from 'hardhat';
import { getAddress, type Address } from 'viem';

type Deployment = {
  chainId: number;
  deployer: Address;
  contracts: {
    AgentRegistry: { address: Address };
    SettlementLedger: { address: Address };
  };
};

const { viem, networkName } = await network.create();
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();

const file = `deployments/${chainId}.json`;
const deployment = JSON.parse(await readFile(file, 'utf8')) as Deployment;
const { AgentRegistry, SettlementLedger } = deployment.contracts;

let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${detail}`);
  if (!ok) failures += 1;
}

console.log(`Checking ${file} on ${networkName} (chain ${chainId})\n`);

for (const [name, entry] of Object.entries(deployment.contracts)) {
  const code = await publicClient.getCode({ address: entry.address });
  const bytes = code ? (code.length - 2) / 2 : 0;
  check(`${name} bytecode`, bytes > 0, `${entry.address} has ${bytes} bytes of code`);
}

const ledger = await viem.getContractAt('SettlementLedger', SettlementLedger.address);
const registry = await viem.getContractAt('AgentRegistry', AgentRegistry.address);

const owner = await ledger.read.owner();
check(
  'Ledger owner',
  getAddress(owner) === getAddress(deployment.deployer),
  `${owner} (expected ${deployment.deployer})`,
);

const isRecorder = await ledger.read.isRecorder([deployment.deployer]);
check('Deployer is recorder', isRecorder, String(isRecorder));

check('Ledger receipts', true, `${await ledger.read.receiptCount()} recorded`);
check('Registry agents', true, `${await registry.read.agentCount()} registered`);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
