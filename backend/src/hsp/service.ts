import { HspAccessError, HspClient } from './client.ts';

export type HspConnectionStatus =
  | { state: 'not_connected' }
  | { state: 'connected'; connectedAt: string; tools: string[] }
  | { state: 'blocked'; checkedAt: string; message: string }
  | { state: 'error'; checkedAt: string; message: string };

/**
 * Holds one shared connection to HSP. It connects on first use, never in a retry loop
 * (the guide says not to keep hitting a blocked endpoint), and remembers the last
 * failure so the UI can say exactly why payments are unavailable.
 */
export class HspService {
  private client: HspClient | undefined;
  private connecting: Promise<HspClient> | undefined;
  private lastStatus: HspConnectionStatus = { state: 'not_connected' };
  private chainConfig: unknown;

  constructor(
    private readonly connectFn: () => Promise<HspClient>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  static forUrl(url: string): HspService {
    return new HspService(() => HspClient.connectHttp(url));
  }

  status(): HspConnectionStatus {
    return this.lastStatus;
  }

  /** Returns the connected client, connecting once if needed. Throws on failure. */
  async get(): Promise<HspClient> {
    if (this.client) return this.client;
    this.connecting ??= this.connectFn()
      .then((client) => {
        this.client = client;
        this.lastStatus = {
          state: 'connected',
          connectedAt: this.now().toISOString(),
          tools: client.tools.map((t) => t.name),
        };
        return client;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.lastStatus = {
          state: error instanceof HspAccessError ? 'blocked' : 'error',
          checkedAt: this.now().toISOString(),
          message,
        };
        throw error;
      })
      .finally(() => {
        this.connecting = undefined;
      });
    return this.connecting;
  }

  /** HSP's get_chain_config, fetched once per connection and returned unchanged. */
  async getChainConfig(refresh = false): Promise<unknown> {
    if (this.chainConfig !== undefined && !refresh) return this.chainConfig;
    const client = await this.get();
    this.chainConfig = (await client.call('get_chain_config')).data;
    return this.chainConfig;
  }

  async close(): Promise<void> {
    await this.client?.close();
    this.client = undefined;
  }
}
