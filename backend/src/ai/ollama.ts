import { z } from 'zod';

/**
 * Minimal client for a local Ollama server (free, runs on your PC).
 * Every answer is requested as JSON matching a schema (Ollama's `format`) and then
 * validated again here: model output is treated as untrusted input.
 */
export class AiUnavailableError extends Error {
  override name = 'AiUnavailableError';
}
export class AiOutputError extends Error {
  override name = 'AiOutputError';
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
  }
}

export type ChatJson = <T>(args: {
  system: string;
  user: string;
  schema: z.ZodType<T>;
}) => Promise<{ value: T; raw: string; model: string }>;

export function createOllamaChat(options: {
  url: string;
  model: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}): ChatJson {
  const fetchFn = options.fetchFn ?? fetch;
  return async ({ system, user, schema }) => {
    let response: Response;
    try {
      response = await fetchFn(new URL('/api/chat', options.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
        body: JSON.stringify({
          model: options.model,
          stream: false,
          format: z.toJSONSchema(schema),
          options: { temperature: 0 },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      });
    } catch (error) {
      throw new AiUnavailableError(
        `Ollama not reachable at ${options.url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new AiUnavailableError(
        `Ollama answered HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
    }

    const body = (await response.json()) as { message?: { content?: string } };
    const raw = body.message?.content ?? '';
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
