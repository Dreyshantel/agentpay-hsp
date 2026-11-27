/**
 * Publishes the source of both contracts on the HSK Chain explorer (Blockscout), so anyone
 * can read and check the code at the deployed addresses. Reads the addresses from
 * deployments/<chainId>.json; constructor arguments match scripts/deploy.ts.
 *
 *   npm run verify:testnet -w contracts
 *   npm run verify:mainnet -w contracts
 */
import { readFile } from 'node:fs/promises';
import hre, { network } from 'hardhat';
import { verifyContract } from '@nomicfoundation/hardhat-verify/verify';

const { viem } = await network.create();
const chainId = await (await viem.getPublicClient()).getChainId();
const record = JSON.parse(await readFile(`deployments/${chainId}.json`, 'utf8')) as {
  deployer: string;
  contracts: Record<'AgentRegistry' | 'SettlementLedger', { address: string; explorer: string }>;
};

const targets = [
  {
    name: 'AgentRegistry',
    contract: 'contracts/AgentRegistry.sol:AgentRegistry',
    constructorArgs: [] as unknown[],
  },
  {
    name: 'SettlementLedger',
    contract: 'contracts/SettlementLedger.sol:SettlementLedger',
    // deploy.ts passes the deployer as the initial owner.
    constructorArgs: [record.deployer] as unknown[],
  },
] as const;

let failed = false;
for (const target of targets) {
  const { address, explorer } = record.contracts[target.name];
  for (const provider of ['blockscout', 'sourcify'] as const) {
    console.log(`\n${target.name} ${address} on ${provider}…`);
    try {
      await verifyContract(
        {
          address,
          contract: target.contract,
          constructorArgs: [...target.constructorArgs],
          provider,
        },
        hre,
      );
      console.log(`  verified: ${explorer}#code`);
    } catch (error) {
      failed = failed || provider === 'blockscout';
      console.error(
        `  ${provider} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
if (failed) process.exitCode = 1;
