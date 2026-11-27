import { z } from 'zod';

/**
 * Every environment variable the backend reads, validated once at startup.
 * A bad or missing value stops the server with a clear message instead of
 * failing later in the middle of a payment.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_PATH: z.string().default('./data/agentpay.sqlite'),

  // HSP Agentic Payment (QA). No API keys: HSP holds them server-side.
  HSP_MCP_URL: z.url().default('https://mcp-qa.hashkeymerchant.com/'),
  // Team name used for HSP attribution. Must never change once payments exist.
  HSP_MERCHANT_NAME: z.string().trim().min(1).optional(),

  // AI provider: "openai-compatible" (Groq by default) or a local "ollama".
  AI_PROVIDER: z.enum(['openai-compatible', 'ollama']).default('openai-compatible'),
  AI_BASE_URL: z.url().default('https://api.groq.com/openai/v1'),
  AI_MODEL: z.string().default('openai/gpt-oss-120b'),
  AI_API_KEY: z.string().trim().min(1).optional(),
  OLLAMA_URL: z.url().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('qwen2.5:3b'),

  // HSK Chain
  HSK_TESTNET_RPC: z.url().default('https://testnet.hsk.xyz'),
  HSK_MAINNET_RPC: z.url().default('https://mainnet.hsk.xyz'),
  // Used to verify settlements independently when HSP settles on Ethereum Sepolia.
  SEPOLIA_RPC: z.url().default('https://ethereum-sepolia-rpc.publicnode.com'),

  // Where SettlementLedger receipts are written. The address is read from
  // contracts/deployments/<chainId>.json unless SETTLEMENT_LEDGER_ADDRESS is set.
  LEDGER_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  SETTLEMENT_LEDGER_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte address')
    .optional(),
  // AgentRegistry on the same network; read from the deployments file unless set.
  AGENT_REGISTRY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte address')
    .optional(),

  // Agent wallets (your Rabby addresses). Optional: they can also be set through the API.
  RESEARCH_AGENT_WALLET: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte address')
    .optional(),
  MARKET_DATA_AGENT_WALLET: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte address')
    .optional(),
  NEWS_AGENT_WALLET: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed 20-byte address')
    .optional(),

  // Key that ONLY writes settlement receipts to our ledger contract (holds gas, never payment funds).
  LEDGER_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 0x-prefixed 32-byte hex private key')
    .optional(),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings in .env as "not set" so optional values stay optional.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = EnvSchema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
