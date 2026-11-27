/**
 * One-shot check of HSP access. Run it once you are allowlisted:
 *
 *   npm run hsp:probe -w backend
 *
 * 1. GET <HSP_MCP_URL>/health (stops here if Cloudflare blocks us: no retry loop, per the guide)
 * 2. Connects over MCP and confirms all eight required tools exist
 * 3. Calls get_chain_config if it needs no arguments
 * 4. Saves everything the server returned to docs/evidence/hsp-probe-<timestamp>.json
 *
 * It only reads. It creates no orders and signs nothing.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.ts';
import { HspAccessError, HspClient, HspMissingToolsError } from '../src/hsp/client.ts';

const config = loadConfig();
const healthUrl = new URL('health', config.HSP_MCP_URL).toString();
const startedAt = new Date().toISOString();

console.log(`HSP endpoint: ${config.HSP_MCP_URL}`);
console.log(`1/3 Health check: GET ${healthUrl}`);

const health = await fetch(healthUrl).catch((error: unknown) => {
  console.error(`    Network error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
const healthText = await health.text();
if (health.status === 403 || healthText.includes('Cloudflare')) {
  console.error('    Blocked (HTTP 403 from Cloudflare): this IP is not allowlisted yet.');
  console.error(
    '    Check `curl -s https://api.ipify.org`, update the HSP sheet, and run this again once.',
  );
  process.exit(1);
}
console.log(`    HTTP ${health.status}: ${healthText.trim()}`);

console.log('2/3 Connecting over MCP and listing tools');
let client: HspClient;
try {
  client = await HspClient.connectHttp(config.HSP_MCP_URL);
} catch (error) {
  if (error instanceof HspAccessError || error instanceof HspMissingToolsError) {
    console.error(`    ${error.message}`);
    process.exit(1);
  }
  throw error;
}
for (const tool of client.tools) console.log(`    - ${tool.name}`);
console.log('    All eight required tools are present.');

console.log('3/3 get_chain_config');
const schema = client.schemaOf('get_chain_config') as { required?: string[] } | undefined;
let chainConfig: unknown = null;
if (schema?.required && schema.required.length > 0) {
  console.log(
    `    Skipped: it requires arguments (${schema.required.join(', ')}). See the saved schema.`,
  );
} else {
  const result = await client.call('get_chain_config');
  chainConfig = result.data;
  console.log(JSON.stringify(chainConfig, null, 2));
}
await client.close();

const evidence = {
  startedAt,
  endpoint: config.HSP_MCP_URL,
  health: { status: health.status, body: healthText.trim() },
  tools: client.tools,
  getChainConfig: chainConfig,
};
await mkdir('../docs/evidence', { recursive: true });
const file = `../docs/evidence/hsp-probe-${startedAt.replace(/[:.]/g, '-')}.json`;
await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`\nSaved the server's responses to ${file.replace('../', '')}`);
