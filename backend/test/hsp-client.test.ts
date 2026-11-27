import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { HspClient, HspMissingToolsError, HspToolError } from '../src/hsp/client.ts';
import { HSP_REQUIRED_TOOLS, matchToolName } from '../src/hsp/tools.ts';

/**
 * A FAKE in-process MCP server used only to test our client's plumbing (tool discovery,
 * result parsing, error handling). Its responses are test fixtures, not HSP data.
 */
function fakeServer(options: { omit?: string[]; prefix?: string } = {}) {
  const server = new McpServer({ name: 'fake-hsp-for-tests', version: '0.0.0' });
  for (const name of HSP_REQUIRED_TOOLS) {
    if (options.omit?.includes(name)) continue;
    server.registerTool(`${options.prefix ?? ''}${name}`, { description: `fake ${name}` }, () => {
      if (name === 'query_payment') {
        return { isError: true, content: [{ type: 'text', text: 'fixture error 30043' }] };
      }
      if (name === 'estimate_fee') {
        return { content: [{ type: 'text', text: 'plain text, not JSON' }] };
      }
      return { content: [{ type: 'text', text: JSON.stringify({ fixture: name }) }] };
    });
  }
  return server;
}

const open: HspClient[] = [];

async function connectTo(server: McpServer): Promise<HspClient> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = await HspClient.connect(clientSide);
  open.push(client);
  return client;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

describe('matchToolName', () => {
  it('accepts exact names and client-added prefixes', () => {
    expect(matchToolName('create_order', 'create_order')).toBe(true);
    expect(matchToolName('hsp-agentic-payment__create_order', 'create_order')).toBe(true);
    expect(matchToolName('create_order_v2', 'create_order')).toBe(false);
  });
});

describe('HspClient', () => {
  it('connects when all eight tools exist and exposes their live schemas', async () => {
    const client = await connectTo(fakeServer());
    expect(client.tools).toHaveLength(8);
    expect(client.schemaOf('create_order')).toBeDefined();
  });

  it('refuses to start when a required tool is missing', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await fakeServer({ omit: ['finalize_payment'] }).connect(serverSide);
    await expect(HspClient.connect(clientSide)).rejects.toBeInstanceOf(HspMissingToolsError);
  });

  it('finds tools behind a client prefix', async () => {
    const client = await connectTo(fakeServer({ prefix: 'hsp-agentic-payment__' }));
    const result = await client.call('get_chain_config');
    expect(result.data).toEqual({ fixture: 'get_chain_config' });
  });

  it('parses JSON results and keeps non-JSON text unchanged', async () => {
    const client = await connectTo(fakeServer());
    expect((await client.call('create_order', { any: 'args' })).data).toEqual({
      fixture: 'create_order',
    });
    expect((await client.call('estimate_fee')).data).toBe('plain text, not JSON');
  });

  it('surfaces tool errors with the server text intact', async () => {
    const client = await connectTo(fakeServer());
    await expect(client.call('query_payment')).rejects.toBeInstanceOf(HspToolError);
    await expect(client.call('query_payment')).rejects.toThrow('fixture error 30043');
  });
});
