import { z } from 'zod';
import { AiOutputError, AiUnavailableError, type ChatJson } from './ollama.ts';

/**
 * Chat client for OpenAI-compatible APIs (Groq by default; OpenRouter also works).
 * Asks for JSON matching a schema via `response_format: json_schema`, then validates the
 * answer again with Zod: the model's output is untrusted input, wherever it runs.
 * Only the request text and the seller's terms are sent; never keys or wallet data.
 */
export function createOpenAiCompatibleChat(options: {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): ChatJson {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  return async ({ system, user, schema }) => {
    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(schema) as Record<string, unknown>;
    let response: Response;
    try {
      response = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
        body: JSON.stringify({
          model: options.model,
          temperature: 0,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'agent_output', strict: false, schema: jsonSchema },
          },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      });
    } catch (error) {
      throw new AiUnavailableError(
        `AI API not reachable at ${options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      // 401/403 = bad key, 429 = rate limit: both mean "AI unavailable right now".
      throw new AiUnavailableError(
        `AI API answered HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
    }

    const body = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const raw = body.choices?.[0]?.message?.content ?? '';
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new AiOutputError('Model output is not JSON', raw);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new AiOutputError(`Model output failed validation: ${parsed.error.message}`, raw);
    }
    return { value: parsed.data, raw, model: options.model };
  };
}
