/**
 * What each selling agent delivers once its payment is SETTLED. Both use free public
 * sources with no API key. If a source fails, the delivery says so; nothing is invented.
 */
export type Delivery =
  { ok: true; content: unknown; source: string } | { ok: false; error: string; source: string };

const COINGECKO_IDS: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  BNB: 'binancecoin',
  USDC: 'usd-coin',
  USDT: 'tether',
};

export async function marketSnapshot(
  symbol: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<Delivery> {
  const source = 'CoinGecko public API';
  const asset = (symbol ?? 'BTC').toUpperCase();
  const id = COINGECKO_IDS[asset];
  if (!id) return { ok: false, error: `No market data source for ${asset}`, source };
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true&include_last_updated_at=true`;
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok)
      return { ok: false, error: `CoinGecko answered HTTP ${response.status}`, source };
    const data = (await response.json()) as Record<string, Record<string, number>>;
    const row = data[id];
    if (!row || typeof row.usd !== 'number')
      return { ok: false, error: 'CoinGecko returned no price', source };
    return {
      ok: true,
      source,
      content: {
        asset,
        priceUsd: row.usd,
        change24hPercent: row.usd_24h_change ?? null,
        volume24hUsd: row.usd_24h_vol ?? null,
        lastUpdated: row.last_updated_at
          ? new Date(row.last_updated_at * 1000).toISOString()
          : null,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), source };
  }
}

export async function newsDigest(
  topic: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<Delivery> {
  const source = 'CoinDesk RSS feed';
  try {
    const response = await fetchFn('https://www.coindesk.com/arc/outboundfeeds/rss/', {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { ok: false, error: `Feed answered HTTP ${response.status}`, source };
    const xml = await response.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => ({
      title: decode(tag(m[1]!, 'title')),
      link: decode(tag(m[1]!, 'link')),
      published: tag(m[1]!, 'pubDate'),
    }));
    const words = (topic ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const matching = words.length
      ? items.filter((i) => words.some((w) => i.title.toLowerCase().includes(w)))
      : items;
    const headlines = (matching.length ? matching : items).slice(0, 5);
    return {
      ok: true,
      source,
      content: {
        topic: topic ?? 'crypto',
        matchedTopic: matching.length > 0,
        headlines,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), source };
  }
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`));
  return m?.[1]?.trim() ?? '';
}

function decode(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export const SELLER_HANDLERS: Record<string, (parameter: string | null) => Promise<Delivery>> = {
  'market-snapshot': (p) => marketSnapshot(p),
  'news-digest': (p) => newsDigest(p),
};
