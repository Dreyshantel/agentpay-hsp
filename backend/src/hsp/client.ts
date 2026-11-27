import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { HSP_REQUIRED_TOOLS, matchToolName, type HspToolName } from './tools.ts';

/** A tool as the server describes it: we keep its live input schema and never invent one. */
export type HspToolInfo = {
  name: string;
  description?: string;
  inputSchema: unknown;
};

/** What a tool call returned, with the parsed JSON when the server sent JSON. */
export type HspToolResult = {
  tool: HspToolName;
  data: unknown;
  rawText: string;
};

/** The QA server refused us at the network edge (Cloudflare 403): not allowlisted yet. */
export class HspAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HspAccessError';
  }
}

/** The server is reachable but is missing tools the guide requires. */
export class HspMissingToolsError extends Error {
  readonly missing: HspToolName[];
  constructor(missing: HspToolName[]) {
    super(`HSP server is missing required tools: ${missing.join(', ')}`);
    this.name = 'HspMissingToolsError';
    this.missing = missing;
  }
}

/** A tool ran and reported an error (MCP `isError: true`). The server's text is kept as-is. */
export class HspToolError extends Error {
  readonly tool: HspToolName;
  readonly rawText: string;
  constructor(tool: HspToolName, rawText: string) {
    super(`HSP tool ${tool} returned an error: ${rawText}`);
    this.name = 'HspToolError';
    this.tool = tool;
    this.rawText = rawText;
  }
}

const CLIENT_INFO = { name: 'agentpay-hsp', version: '0.1.0' };

/**
 * The only module allowed to talk to HSP. It connects over MCP, checks that all eight
 * required tools exist, and passes arguments and results through without changing them.
 * Payment rules (approvals, policy, re-quoting) live above this layer, not in it.
 */
export class HspClient {
  private readonly client: Client;
  /** Required tool name -> the exact name the server uses for it. */
  private readonly toolNames: Map<HspToolName, string>;
  readonly tools: HspToolInfo[];

  private constructor(client: Client, tools: HspToolInfo[], toolNames: Map<HspToolName, string>) {
    this.client = client;
    this.tools = tools;
    this.toolNames = toolNames;
  }

  /** Connects to the live HSP server at `url` over Streamable HTTP. */
  static async connectHttp(url: string): Promise<HspClient> {
    const transport = new StreamableHTTPClientTransport(new URL(url));
    try {
      return await HspClient.connect(transport);
    } catch (error) {
      if (error instanceof StreamableHTTPError && error.code === 403) {
        throw new HspAccessError(
          'HSP QA answered 403: this IP is not on the allowlist yet. Ask HSP to add your current public IP, then retry once.',
        );
      }
      throw error;
    }
  }

  /** Connects over any MCP transport (tests use an in-memory one). */
  static async connect(transport: Transport): Promise<HspClient> {
    const client = new Client(CLIENT_INFO);
    await client.connect(transport);

    const listed = await client.listTools();
    const tools: HspToolInfo[] = listed.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));

    const toolNames = new Map<HspToolName, string>();
    const missing: HspToolName[] = [];
    for (const required of HSP_REQUIRED_TOOLS) {
      const found = tools.find((tool) => matchToolName(tool.name, required));
      if (found) toolNames.set(required, found.name);
      else missing.push(required);
    }

    if (missing.length > 0) {
      await client.close();
      throw new HspMissingToolsError(missing);
    }
    return new HspClient(client, tools, toolNames);
  }

  /** The server's live input schema for a required tool. */
  schemaOf(tool: HspToolName): unknown {
    const serverName = this.toolNames.get(tool);
    return this.tools.find((t) => t.name === serverName)?.inputSchema;
  }

  /** Calls a required tool with arguments exactly as given and returns its result unchanged. */
  async call(tool: HspToolName, args: Record<string, unknown> = {}): Promise<HspToolResult> {
    const serverName = this.toolNames.get(tool);
    if (!serverName) throw new HspMissingToolsError([tool]);

    const result = await this.client.callTool({ name: serverName, arguments: args });
    const content = Array.isArray(result.content) ? result.content : [];
    const rawText = content
      .filter((item): item is { type: 'text'; text: string } => item?.type === 'text')
      .map((item) => item.text)
      .join('\n');

    if (result.isError) throw new HspToolError(tool, rawText);

    return { tool, data: result.structuredContent ?? parseJson(rawText), rawText };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

/** Parses JSON text; returns the original text when it is not JSON (never guesses). */
function parseJson(text: string): unknown {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
