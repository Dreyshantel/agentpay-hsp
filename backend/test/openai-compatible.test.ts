import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiOutputError, AiUnavailableError } from '../src/ai/ollama.ts';
import { createOpenAiCompatibleChat } from '../src/ai/openai-compatible.ts';
import { loadConfig } from '../src/config.ts';

const schema = z.object({ serviceId: z.string().nullable(), reason: z.string() });

/** Records the request and answers with a canned OpenAI-style body. Test-only. */
function fakeApi(content: string, status = 200) {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
    [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status });
  }) as typeof fetch;
  return { fetchFn, seen };
}

const base = {
  baseUrl: 'https://api.groq.com/openai/v1/',
  apiKey: 'test-key',
  model: 'openai/gpt-oss-120b',
};

describe('createOpenAiCompatibleChat', () => {
  it('sends a json_schema request with a bearer key and returns validated output', async () => {
    const api = fakeApi('{"serviceId":"market-snapshot","reason":"asks for a price"}');
    const chat = createOpenAiCompatibleChat({ ...base, fetchFn: api.fetchFn });
    const result = await chat({ system: 's', user: 'u', schema });

    expect(result.value).toEqual({ serviceId: 'market-snapshot', reason: 'asks for a price' });
    expect(result.model).toBe('openai/gpt-oss-120b');
    const sent = api.seen[0]!;
    expect(sent.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(sent.headers.authorization).toBe('Bearer test-key');
    const format = sent.body.response_format as {
      type: string;
      json_schema: { schema: Record<string, unknown> };
    };
    expect(format.type).toBe('json_schema');
    expect(format.json_schema.schema).not.toHaveProperty('$schema');
    expect(format.json_schema.schema).toHaveProperty('properties.serviceId');
  });

  it('treats invalid or off-schema output as an AI output error', async () => {
    const notJson = createOpenAiCompatibleChat({ ...base, fetchFn: fakeApi('hello').fetchFn });
    await expect(notJson({ system: 's', user: 'u', schema })).rejects.toBeInstanceOf(AiOutputError);
    const wrong = createOpenAiCompatibleChat({
      ...base,
      fetchFn: fakeApi('{"serviceId":5}').fetchFn,
    });
    await expect(wrong({ system: 's', user: 'u', schema })).rejects.toBeInstanceOf(AiOutputError);
  });

  it('treats rate limits and bad keys as "AI unavailable" so the rule fallback takes over', async () => {
    const limited = createOpenAiCompatibleChat({ ...base, fetchFn: fakeApi('{}', 429).fetchFn });
    await expect(limited({ system: 's', user: 'u', schema })).rejects.toBeInstanceOf(
      AiUnavailableError,
    );
  });
});

describe('AI config', () => {
  it('defaults to Groq with gpt-oss-120b and no key', () => {
    const config = loadConfig({});
    expect(config.AI_PROVIDER).toBe('openai-compatible');
    expect(config.AI_BASE_URL).toBe('https://api.groq.com/openai/v1');
    expect(config.AI_MODEL).toBe('openai/gpt-oss-120b');
    expect(config.AI_API_KEY).toBeUndefined();
  });
});
