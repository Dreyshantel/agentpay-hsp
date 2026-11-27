// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title AgentRegistry
/// @notice Public, on-chain identity for AI agents that buy and sell services.
///         Each agent has an owner (who may update it), a wallet that receives
///         payments, and a hash of its current payment terms so anyone can check
///         that the terms an agent quoted off-chain are the ones it published.
/// @dev    Holds no funds. Agent ids are chosen off-chain, e.g. keccak256("market-data-agent").
contract AgentRegistry {
    struct Agent {
        address owner;
        address wallet;
        bytes32 termsHash;
        string metadataURI;
        bool active;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    mapping(bytes32 agentId => Agent) private _agents;
    bytes32[] private _agentIds;

    event AgentRegistered(
        bytes32 indexed agentId,
        address indexed owner,
        address wallet,
        bytes32 termsHash,
        string metadataURI
    );
    event AgentTermsUpdated(bytes32 indexed agentId, bytes32 termsHash, string metadataURI);
    event AgentWalletUpdated(bytes32 indexed agentId, address wallet);
    event AgentStatusChanged(bytes32 indexed agentId, bool active);
    event AgentOwnershipTransferred(bytes32 indexed agentId, address indexed newOwner);

    error AgentAlreadyExists(bytes32 agentId);
    error AgentNotFound(bytes32 agentId);
    error NotAgentOwner(bytes32 agentId, address caller);
    error ZeroAddress();
    error ZeroAgentId();

    modifier onlyAgentOwner(bytes32 agentId) {
        address owner = _agents[agentId].owner;
        if (owner == address(0)) revert AgentNotFound(agentId);
        if (owner != msg.sender) revert NotAgentOwner(agentId, msg.sender);
        _;
    }

    /// @notice Registers a new agent owned by the caller.
    function register(
        bytes32 agentId,
        address wallet,
        bytes32 termsHash,
        string calldata metadataURI
    ) external {
        if (agentId == bytes32(0)) revert ZeroAgentId();
        if (wallet == address(0)) revert ZeroAddress();
        if (_agents[agentId].owner != address(0)) revert AgentAlreadyExists(agentId);

        uint64 now64 = uint64(block.timestamp);
        _agents[agentId] = Agent({
            owner: msg.sender,
            wallet: wallet,
            termsHash: termsHash,
            metadataURI: metadataURI,
            active: true,
            registeredAt: now64,
            updatedAt: now64
        });
        _agentIds.push(agentId);

        emit AgentRegistered(agentId, msg.sender, wallet, termsHash, metadataURI);
    }

    /// @notice Publishes new payment terms. Off-chain quotes must hash to this value.
    function updateTerms(
        bytes32 agentId,
        bytes32 termsHash,
        string calldata metadataURI
    ) external onlyAgentOwner(agentId) {
        Agent storage agent = _agents[agentId];
        agent.termsHash = termsHash;
        agent.metadataURI = metadataURI;
        agent.updatedAt = uint64(block.timestamp);
        emit AgentTermsUpdated(agentId, termsHash, metadataURI);
    }

    function updateWallet(bytes32 agentId, address wallet) external onlyAgentOwner(agentId) {
        if (wallet == address(0)) revert ZeroAddress();
        _agents[agentId].wallet = wallet;
        _agents[agentId].updatedAt = uint64(block.timestamp);
        emit AgentWalletUpdated(agentId, wallet);
    }

    function setActive(bytes32 agentId, bool active) external onlyAgentOwner(agentId) {
        _agents[agentId].active = active;
        _agents[agentId].updatedAt = uint64(block.timestamp);
        emit AgentStatusChanged(agentId, active);
    }

    function transferAgentOwnership(
        bytes32 agentId,
        address newOwner
    ) external onlyAgentOwner(agentId) {
        if (newOwner == address(0)) revert ZeroAddress();
        _agents[agentId].owner = newOwner;
        emit AgentOwnershipTransferred(agentId, newOwner);
    }

    function getAgent(bytes32 agentId) external view returns (Agent memory) {
        Agent memory agent = _agents[agentId];
        if (agent.owner == address(0)) revert AgentNotFound(agentId);
        return agent;
    }

    function exists(bytes32 agentId) external view returns (bool) {
        return _agents[agentId].owner != address(0);
    }

    function agentCount() external view returns (uint256) {
        return _agentIds.length;
    }

    function agentIdAt(uint256 index) external view returns (bytes32) {
        return _agentIds[index];
    }
}
