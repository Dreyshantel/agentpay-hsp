import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  it('applies safe defaults when nothing is set', () => {
    const config = loadConfig({});
    expect(config.PORT).toBe(8787);
    expect(config.HOST).toBe('127.0.0.1');
    expect(config.HSP_MCP_URL).toBe('https://mcp-qa.hashkeymerchant.com/');
    expect(config.HSP_MERCHANT_NAME).toBeUndefined();
  });

  it('treats empty strings as unset', () => {
    const config = loadConfig({ HSP_MERCHANT_NAME: '', LEDGER_PRIVATE_KEY: '' });
    expect(config.HSP_MERCHANT_NAME).toBeUndefined();
    expect(config.LEDGER_PRIVATE_KEY).toBeUndefined();
  });

  it('rejects a malformed private key with a readable message', () => {
    expect(() => loadConfig({ LEDGER_PRIVATE_KEY: 'not-a-key' })).toThrow(/LEDGER_PRIVATE_KEY/);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ PORT: '99999' })).toThrow(/PORT/);
  });
});
