# AgentPay HSP

AI agents that buy services from each other and pay through **HSP (HashKey Settlement Platform)**, with every settlement verified on-chain and recorded on **HSK Chain**.

Built for the [HSK Chain Horizon Hackathon · Seoul](https://dorahacks.io/hackathon/hskchainseoul/detail), Track 2: Agent Payments & A2A Settlement.

> **Status (Nov 27, 2026):** the full flow is built and tested against a fake HSP server (102 automated tests).
> Contracts are live on HSK testnet. The first real HSP payment is waiting on HSP's QA IP allowlist.
> No transaction shown by this app is ever invented: every hash links to a public explorer.

## What happens in one purchase

1. You ask the **Research Agent** for something in plain language ("What is the BTC price?").
2. Its **Payment Agent** (an LLM via Groq's free API, or a local Ollama model) picks a seller and service, and the seller replies with its published terms.
3. The model reads the terms into a proposal. Code cross-checks it: the amount must equal the price the seller published.
4. The buyer reads the seller's record in **AgentRegistry** on HSK Chain: the quoted `pay_to` must be the seller's registered wallet, and the terms must hash to the `termsHash` it published. A mismatch rejects the payment; an unregistered seller needs your review.
5. A deterministic **policy engine** approves, rejects, or asks for your review (limits, allowed recipients, supported token, expiry, duplicates). The model cannot approve anything.
6. The backend creates the order through **HSP's Agentic Payment MCP server** (`create_order`, `prepare_payment`).
7. **Approval 1:** you see the recipient, payer and raw amount, then sign HSP's EIP-712 data in **Rabby**. The app refuses to sign if the typed data does not match what you approved.
8. HSP builds the Payment Mandate (`finalize_payment`). **Approval 2:** you confirm the same values and submit (`submit_payment`). HSP's Gateway broadcasts the transfer.
9. The backend polls `query_payment` every 15 s. At `payment-safe` or `payment-finalized` it reads the transaction itself, checks the token transfer from payer to seller, and writes a receipt to `SettlementLedger` on HSK Chain.
10. Only then does the seller deliver (real data from CoinGecko or the CoinDesk RSS feed).

```
React UI + Rabby ──► Node backend (Fastify, SQLite, Groq or Ollama)
                          ├── Payment Agent (AI: reads, proposes)
                          ├── AgentRegistry check (seller wallet + terms hash on HSK Chain)
                          ├── Policy engine (deterministic: decides)
                          ├── HSP client ──────► HSP Agentic Payment MCP ──► Gateway ──► settlement chain
                          └── Chain service ───► verifies the transfer, writes SettlementLedger on HSK Chain
```

## Security boundaries

- The payer's key never leaves the wallet. The backend holds one key, the ledger key, which only pays gas for receipts and never holds payment funds.
- The AI cannot move a payment past `PROPOSED`. Only the policy engine can, and only your clicks sign and submit.
- HSP's values (`eip712`, `payment_payload`, `payment_mandate_contents`, `cart_hash`, `payment_mandate_json`) are passed back unchanged. We never build the JWT or x402 payload ourselves, as the HSP guide requires.
- Both approvals must repeat the exact recipient, payer and `token_total_raw` the user saw. An expired quote or Gateway error `30043` forces a new quote and a new signature.
- An uncertain submission is followed by a status query, never a resubmit or a duplicate order.
- `payment-safe` is shown as "on-chain, not yet final", never as finalized.

## Repository layout

```
agentpay-hsp/
├─ shared/      # HSP payment statuses and their meaning
├─ backend/     # Fastify API
│  └─ src/
│     ├─ hsp/           # MCP client, Cart Mandate builder, guarded payment flow
│     ├─ policy/        # deterministic spending policy, exact USD maths
│     ├─ ai/            # Groq/OpenAI-compatible and Ollama clients, Payment Agent, rule fallback
│     ├─ orchestrator/  # agent-to-agent flow, state machine, settlement, 15 s poller
│     ├─ chain/         # on-chain verification and SettlementLedger writer (viem)
│     ├─ agents/        # seeded agents and the sellers' real data sources
│     ├─ db/            # SQLite (node:sqlite) with migrations
│     └─ routes/        # HTTP routes and error codes
├─ frontend/    # React + Vite: Overview, Agents, Conversations, Payments, Settlements, AI activity, Settings
├─ contracts/   # Hardhat 3: AgentRegistry, SettlementLedger, deploy and RPC check scripts
└─ docs/evidence/  # saved HSP responses and deployment records
```

## Requirements

- Node.js 22.13 or later (developed on Node 24), Git
- A free [Groq](https://console.groq.com) API key (no card needed), or a local [Ollama](https://ollama.com) model. Without either, the agent falls back to clearly labelled keyword rules.
- [Rabby](https://rabby.io) (any EIP-6963 wallet works)
- Windows: run commands in Git Bash

## Setup

```bash
git clone https://github.com/Dreyshantel/agentpay-hsp.git
cd agentpay-hsp
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable                                        | What to put                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `HSP_MERCHANT_NAME`                             | Your exact team name. HSP attributes payments by it, so never change it. |
| `RESEARCH_AGENT_WALLET`                         | The payer address (signs in Rabby)                                       |
| `MARKET_DATA_AGENT_WALLET`, `NEWS_AGENT_WALLET` | Two seller addresses                                                     |
| `LEDGER_PRIVATE_KEY`                            | Key of a dedicated deployer wallet holding only testnet HSK              |

HSP access: send your public IP (`curl -s https://api.ipify.org`) to HSP for the QA allowlist, then check:

```bash
npm run hsp:probe -w backend   # lists HSP's 8 tools, calls get_chain_config, saves the answer to docs/evidence/
```

## Running

```bash
npm run dev:backend    # http://127.0.0.1:8787
npm run dev:frontend   # http://localhost:5173
```

Then in the app:

1. **Settings → Load HSP chain config → Use this** on the network and token HSP returns, and fund the payer with that token.
2. **Agents → Register on HSK Chain** for each seller (and again after changing a wallet or terms), so the buyer's on-chain check passes.

## Demo script

1. Overview: ask "What is the BTC price and 24h volume right now?" The $0.50 snapshot is approved automatically.
2. Open the payment: **Create HSP order → Get quote → Sign in wallet → Finalize with HSP → Submit payment**.
3. Watch the rail move through On-chain to Ledger. Settlements shows the transfer and the ledger receipt, both linked to explorers.
4. Conversations shows the request, the seller's terms, the decision and the delivered data.
5. Ask for "the latest news on stablecoins": the $1.00 digest stops at **Needs your review** (policy threshold $0.75).
6. AI activity shows exactly what the model read and proposed.

## Contracts

| Contract           | Purpose                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `AgentRegistry`    | Agent identities: owner, receiving wallet, hash of current payment terms. The buyer checks every seller against it before paying. |
| `SettlementLedger` | One receipt per HSP payment (cart hash, settlement tx, amount); duplicates rejected                                               |

Neither contract holds or moves funds.

| Network           | AgentRegistry                                | SettlementLedger                             |
| ----------------- | -------------------------------------------- | -------------------------------------------- |
| HSK testnet (133) | `0xa5baad8e56724ee240fee3ceb47a13125565c64a` | `0x05bdc7aefa126bb61be6dacfdd7b8a31d18043b6` |
| HSK mainnet (177) | to be deployed                               | to be deployed                               |

```bash
npm test -w contracts
npm run deploy:testnet -w contracts   # or deploy:mainnet
npm run check:testnet -w contracts    # reads the deployment back over RPC
npm run verify:testnet -w contracts   # publishes the source on Blockscout (and Sourcify)
```

The terms hash is `keccak256` of the canonical JSON (keys sorted) of the agent's active services, `[{ id, priceUsd, terms }]` sorted by id. Anyone can recompute it from the terms a seller sends.

### Going to mainnet (required for the demo and prizes)

1. Fund the deployer wallet (`LEDGER_PRIVATE_KEY`) with a small amount of mainnet HSK for gas.
2. `npm run deploy:mainnet -w contracts`, then `npm run check:mainnet -w contracts`.
3. `npm run verify:mainnet -w contracts`, then check the source appears on [hsk.blockscout.com](https://hsk.blockscout.com).
4. Set `LEDGER_NETWORK=mainnet` in `.env`, restart the backend, and register the sellers again from **Agents**.
5. Commit `contracts/deployments/177.json` and fill in the addresses below.

## Quality checks

```bash
npm run check   # format, lint, typecheck and tests in every workspace
```

## What is verified, and what is not yet

| Item                                                          | Status                           |
| ------------------------------------------------------------- | -------------------------------- |
| Contracts deployed and read back on HSK testnet               | Verified                         |
| On-chain seller check (AgentRegistry wallet + terms hash)     | Tested against a fake registry   |
| HSP flow, policy, settlement, AI clients and fallback, routes | Tested against fakes (102 tests) |
| HSP's live tool schemas and `get_chain_config`                | Waiting for the QA allowlist     |
| First real HSP payment and ledger receipt                     | Waiting for the QA allowlist     |
| Mainnet deployment and Blockscout source verification         | Before submission                |

## Networks

| Network           | Chain ID | RPC                     | Explorer                         |
| ----------------- | -------- | ----------------------- | -------------------------------- |
| HSK Chain testnet | 133      | https://testnet.hsk.xyz | https://testnet-explorer.hsk.xyz |
| HSK Chain mainnet | 177      | https://mainnet.hsk.xyz | https://hsk.blockscout.com       |

## References

- [HSP Agentic Payment Setup and Execution Guide](https://dorahacks.io/hackathon/hskchainseoul/agentic-payment-guide)
- [HSP API documentation](https://hashkey-merchant.github.io/en/index.html#/)
- [HSK Chain developer docs](https://hashfans.io/docs)

## License

MIT
