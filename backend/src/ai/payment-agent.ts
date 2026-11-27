import { z } from 'zod';
import { parseUsd } from '../policy/money.ts';
import { AiOutputError, AiUnavailableError, type ChatJson } from './ollama.ts';

/**
 * The Payment Agent's "thinking" steps. The model only reads and proposes; every
 * output is cross-checked against the seller's published terms in code, and the policy
 * engine (not the model) decides. If Ollama is down, a simple, clearly labelled
 * rule-based fallback is used and recorded as such.
 */

export type CatalogEntry = {
  serviceId: string;
  agentId: string;
  agentName: string;
  name: string;
  description: string;
  priceUsd: string;
};

const MatchSchema = z.object({
  serviceId: z.string().nullable(),
  parameter: z.string().max(100).nullable(),
  reason: z.string().max(400),
});
export type ServiceMatch = z.infer<typeof MatchSchema> & { source: 'ai' | 'rules' };

const TermsSchema = z.object({
  amountUsd: z.string(),
  currency: z.string(),
  settlement: z.string(),
  offerValidMinutes: z.number().nullable(),
  issues: z.array(z.string().max(200)).max(10),
  summary: z.string().max(400),
});
export type TermsReading = {
  amountUsd: string;
  offerValidMinutes: number;
  issues: string[];
  summary: string;
  source: 'ai' | 'rules';
};

export type AiTrace = { model: string; input: string; output: unknown };

export class PaymentAgent {
  constructor(
    private readonly chat: ChatJson | undefined,
    private readonly record: (kind: string, trace: AiTrace) => void,
  ) {}

  /** Picks the service that answers a natural-language request. */
  async matchRequest(request: string, catalog: CatalogEntry[]): Promise<ServiceMatch> {
    const input = JSON.stringify({ request, catalog });
    try {
      if (!this.chat) throw new AiUnavailableError('AI disabled');
      const { value, model } = await this.chat({
        system:
          'You are the Payment Agent of a research AI. Choose the one service from the catalog that best answers the request, ' +
          'or null if none fits. Extract the single key parameter (asset symbol or news topic) from the request. ' +
          'Only use serviceId values that appear in the catalog. Reply with JSON only.',
        user: input,
        schema: MatchSchema,
      });
      const known =
        value.serviceId === null || catalog.some((c) => c.serviceId === value.serviceId);
      if (!known)
        throw new AiOutputError(
          `Model chose unknown service ${value.serviceId}`,
          JSON.stringify(value),
        );
      const result = { ...value, source: 'ai' as const };
      this.record('match_request', { model, input, output: result });
      return result;
    } catch (error) {
      if (!(error instanceof AiUnavailableError) && !(error instanceof AiOutputError)) throw error;
      const result = ruleMatch(request, catalog, error.message);
      this.record('match_request', { model: 'rules (AI unavailable)', input, output: result });
      return result;
    }
  }

  /** Reads the seller's terms into a structured proposal and flags problems. */
  async readTerms(
    terms: Record<string, unknown>,
    publishedPriceUsd: string,
  ): Promise<TermsReading> {
    const input = JSON.stringify({ terms });
    let reading: TermsReading;
    let model = 'rules (AI unavailable)';
    try {
      if (!this.chat) throw new AiUnavailableError('AI disabled');
      const result = await this.chat({
        system:
          "You read a selling agent's payment terms for a buyer. Extract the price amount as a decimal string, the currency, " +
          'the settlement method and how many minutes the offer is valid. List anything missing, unclear or unusual in "issues". ' +
          'Write a one-sentence plain summary. Do not invent values that are not in the terms. Reply with JSON only.',
        user: input,
        schema: TermsSchema,
      });
      model = result.model;
      reading = {
        amountUsd: result.value.amountUsd,
        offerValidMinutes: result.value.offerValidMinutes ?? 0,
        issues: result.value.issues,
        summary: result.value.summary,
        source: 'ai',
      };
      if (result.value.currency.toUpperCase() !== 'USD') {
        reading.issues.push(
          `Currency is ${result.value.currency}, but HSP carts are priced in USD`,
        );
      }
    } catch (error) {
      if (!(error instanceof AiUnavailableError) && !(error instanceof AiOutputError)) throw error;
      reading = ruleTerms(terms, error.message);
    }

    // Deterministic cross-check: the amount must match the price the seller published.
    const read = parseUsd(reading.amountUsd);
    const published = parseUsd(publishedPriceUsd);
    if (read === undefined || read !== published) {
      reading.issues.push(
        `Amount read from terms (${reading.amountUsd}) does not match the published price (${publishedPriceUsd})`,
      );
    }
    if (reading.offerValidMinutes <= 0) reading.issues.push('Offer validity period is missing');

    this.record('read_terms', { model, input, output: reading });
    return reading;
  }
}

/** Fallback when Ollama is unavailable: keyword overlap with service names and descriptions. */
function ruleMatch(request: string, catalog: CatalogEntry[], why: string): ServiceMatch {
  const words = new Set(request.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const score = (c: CatalogEntry) =>
    `${c.name} ${c.description}`
      .toLowerCase()
      .match(/[a-z0-9]+/g)!
      .filter((w) => w.length > 3 && words.has(w)).length;
  const best = [...catalog].sort((a, b) => score(b) - score(a))[0];
  const symbol = request.match(/\b(BTC|ETH|HSK|SOL|BNB|USDC|USDT)\b/i)?.[1]?.toUpperCase() ?? null;
  return best && score(best) > 0
    ? {
        serviceId: best.serviceId,
        parameter: symbol,
        reason: `Keyword match (${why})`,
        source: 'rules',
      }
    : { serviceId: null, parameter: null, reason: `No keyword match (${why})`, source: 'rules' };
}

function ruleTerms(terms: Record<string, unknown>, why: string): TermsReading {
  const price = terms.price as { amount?: unknown; currency?: unknown } | undefined;
  const issues: string[] = [];
  if (price?.currency !== 'USD') issues.push('Price currency is not USD');
  return {
    amountUsd: typeof price?.amount === 'string' ? price.amount : '',
    offerValidMinutes: typeof terms.offerValidMinutes === 'number' ? terms.offerValidMinutes : 0,
    issues,
    summary: `Read from structured terms without AI (${why}).`,
    source: 'rules',
  };
}
