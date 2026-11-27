import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { keccak256, toHex, zeroAddress, zeroHash } from 'viem';

const { viem } = await network.create();

const agentId = keccak256(toHex('market-data-agent'));
const termsHash = keccak256(toHex('{"price_usd":"1.00","token":"USDC"}'));

async function deploy() {
  const [owner, stranger, wallet] = await viem.getWalletClients();
  const registry = await viem.deployContract('AgentRegistry');
  const asStranger = await viem.getContractAt('AgentRegistry', registry.address, {
    client: { wallet: stranger! },
  });
  return { registry, asStranger, owner: owner!, stranger: stranger!, wallet: wallet! };
}

describe('AgentRegistry', () => {
  it('registers an agent and emits AgentRegistered', async () => {
    const { registry, owner, wallet } = await deploy();

    await viem.assertions.emitWithArgs(
      registry.write.register([agentId, wallet.account.address, termsHash, 'ipfs://agent-card']),
      registry,
      'AgentRegistered',
      [agentId, owner.account.address, wallet.account.address, termsHash, 'ipfs://agent-card'],
    );

    const agent = await registry.read.getAgent([agentId]);
    assert.equal(agent.owner.toLowerCase(), owner.account.address.toLowerCase());
    assert.equal(agent.wallet.toLowerCase(), wallet.account.address.toLowerCase());
    assert.equal(agent.termsHash, termsHash);
    assert.equal(agent.active, true);
    assert.equal(await registry.read.agentCount(), 1n);
    assert.equal(await registry.read.agentIdAt([0n]), agentId);
  });

  it('rejects a duplicate id, a zero id and a zero wallet', async () => {
    const { registry, wallet } = await deploy();
    await registry.write.register([agentId, wallet.account.address, termsHash, '']);

    await viem.assertions.revertWithCustomErrorWithArgs(
      registry.write.register([agentId, wallet.account.address, termsHash, '']),
      registry,
      'AgentAlreadyExists',
      [agentId],
    );
    await viem.assertions.revertWithCustomError(
      registry.write.register([zeroHash, wallet.account.address, termsHash, '']),
      registry,
      'ZeroAgentId',
    );
    await viem.assertions.revertWithCustomError(
      registry.write.register([keccak256(toHex('other')), zeroAddress, termsHash, '']),
      registry,
      'ZeroAddress',
    );
  });

  it('lets only the agent owner update terms', async () => {
    const { registry, asStranger, stranger, wallet } = await deploy();
    await registry.write.register([agentId, wallet.account.address, termsHash, '']);
    const newTerms = keccak256(toHex('{"price_usd":"2.00"}'));

    await viem.assertions.revertWithCustomErrorWithArgs(
      asStranger.write.updateTerms([agentId, newTerms, '']),
      registry,
      'NotAgentOwner',
      [agentId, stranger.account.address],
    );

    await viem.assertions.emitWithArgs(
      registry.write.updateTerms([agentId, newTerms, 'ipfs://v2']),
      registry,
      'AgentTermsUpdated',
      [agentId, newTerms, 'ipfs://v2'],
    );
    assert.equal((await registry.read.getAgent([agentId])).termsHash, newTerms);
  });

  it('can deactivate an agent and reports unknown agents', async () => {
    const { registry, wallet } = await deploy();
    await registry.write.register([agentId, wallet.account.address, termsHash, '']);
    await registry.write.setActive([agentId, false]);
    assert.equal((await registry.read.getAgent([agentId])).active, false);

    const unknown = keccak256(toHex('nobody'));
    assert.equal(await registry.read.exists([unknown]), false);
    await viem.assertions.revertWithCustomErrorWithArgs(
      registry.read.getAgent([unknown]),
      registry,
      'AgentNotFound',
      [unknown],
    );
  });
});
