import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const app = buildApp(loadConfig({ NODE_ENV: 'test' }));

afterAll(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('reports the service as up', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);

    const body = response.json<{ status: string; service: string; hspMerchantNameSet: boolean }>();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('agentpay-hsp-backend');
    expect(body.hspMerchantNameSet).toBe(false);
  });
});
