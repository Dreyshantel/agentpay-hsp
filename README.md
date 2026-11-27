# AgentPay HSP

Autonomous AI agents that buy services from each other and pay through **HSP (HashKey Settlement Platform)**, with settlement receipts recorded on **HSK Chain**.

Built for the [HSK Chain Horizon Hackathon · Seoul](https://dorahacks.io/hackathon/hskchainseoul/detail), Track 2: Agent Payments & A2A Settlement.

> **Status: contracts (Phase 4 prep).** Tooling, a health-checked backend and tested HSK Chain contracts are in place.
> No payment features exist yet. Every transaction shown in this project will link to a real explorer entry.

## How it works (target design)

1. A **receiving agent** publishes a service and its payment terms.
2. A **requesting agent** asks for the service; its **Payment Agent** interprets the terms with a local LLM (Ollama).
3. A deterministic **policy engine** approves, rejects, or asks for human approval. The LLM never controls funds.
4. The backend creates an HSP order (Cart Mandate) through HSP's official Agentic Payment MCP server.
5. The user signs the EIP-712 payment authorization in **MetaMask**.
6. HSP builds the Payment Mandate, and its Gateway executes the transfer on-chain.
7. The backend verifies the transaction independently and writes a receipt to our `SettlementLedger` contract on HSK Chain.

## Repository layout

```
agentpay-hsp/
├─ shared/      # types and helpers used by backend and frontend (e.g. HSP payment statuses)
├─ backend/     # Node + TypeScript API (Fastify): agents, orchestration, policy, HSP client, chain service
├─ frontend/    # React + Vite + TypeScript UI
└─ contracts/   # Hardhat 3: AgentRegistry, SettlementLedger (+ tests, deploy script)
```

## Requirements

- Node.js 20 or later (developed on Node 24)
- Git
- Windows users: run commands in **Git Bash**

## Setup

```bash
git clone https://github.com/Dreyshantel/agentpay-hsp.git
cd agentpay-hsp
npm install
cp .env.example .env      # then edit .env
```

## Running

In two Git Bash windows:

```bash
npm run dev:backend       # API on http://127.0.0.1:8787
npm run dev:frontend      # UI on http://localhost:5173
```

Open http://localhost:5173. The page shows the backend's live health status.

## Quality checks

```bash
npm run check             # format check + lint + typecheck + tests, all workspaces
npm test                  # tests only
npm run format            # auto-format everything with Prettier
```

## Contracts

| Contract           | Purpose                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------- |
| `AgentRegistry`    | Agent identities: owner, receiving wallet, hash of current payment terms                |
| `SettlementLedger` | One receipt per HSP payment (cart hash, settlement tx, amount); duplicates are rejected |

Neither contract holds or moves funds. Payments go through HSP's Gateway; the ledger stores the evidence.

```bash
npm test -w contracts              # compile + run the contract tests
npm run deploy:testnet -w contracts   # needs LEDGER_PRIVATE_KEY in .env with testnet HSK
```

Deployed addresses are saved to `contracts/deployments/<chainId>.json`.

## Configuration

All settings come from `.env` and are validated at startup (`backend/src/config.ts`).
A wrong value stops the server with a message naming the variable. See `.env.example` for every option.

Secrets policy: `.env` is git-ignored. The payer's key never leaves MetaMask; the only key the backend may hold is a ledger key with gas funds, never payment funds.

## Networks

| Network           | Chain ID | RPC                     | Explorer                         |
| ----------------- | -------- | ----------------------- | -------------------------------- |
| HSK Chain testnet | 133      | https://testnet.hsk.xyz | https://testnet-explorer.hsk.xyz |
| HSK Chain mainnet | 177      | https://mainnet.hsk.xyz | https://hsk.blockscout.com       |

The settlement network for HSP payments comes from HSP's `get_chain_config` at runtime, never from hardcoded values.

## References

- [HSP Agentic Payment Setup and Execution Guide](https://dorahacks.io/hackathon/hskchainseoul/agentic-payment-guide)
- [HSP API documentation](https://hashkey-merchant.github.io/en/index.html#/)
- [HSK Chain developer docs](https://hashfans.io/docs)

## License

MIT
