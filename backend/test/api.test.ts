import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/database.ts';

const db = openDatabase(':memory:');
const app = buildApp(loadConfig({ NODE_ENV: 'test' }), { db });

afterAll(async () => {
  await app.close();
  db.close();
});

describe('agents API', () => {
  it('lists the seeded agents with their services', async () => {
    const response = await app.inject({ method: 'GET', url: '/agents' });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ id: string; services: { id: string }[] }[]>();
    expect(body.map((a) => a.id).sort()).toEqual([
      'market-data-agent',
      'news-agent',
      'research-agent',
    ]);
    expect(body.find((a) => a.id === 'news-agent')?.services.map((s) => s.id)).toEqual([
      'news-digest',
    ]);
  });

  it('returns 404 for an unknown agent', async () => {
    const response = await app.inject({ method: 'GET', url: '/agents/nobody' });
    expect(response.statusCode).toBe(404);
  });

  it('sets a wallet and rejects a malformed one', async () => {
    const ok = await app.inject({
      method: 'PUT',
      url: '/agents/news-agent/wallet',
      payload: { walletAddress: '0x00000000000000000000000000000000000000bb' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ walletAddress: string }>().walletAddress).toBe(
      '0x00000000000000000000000000000000000000bb',
    );

    const bad = await app.inject({
      method: 'PUT',
      url: '/agents/news-agent/wallet',
      payload: { walletAddress: 'not-an-address' },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('payments API', () => {
  it('starts empty: no invented payments', async () => {
    const response = await app.inject({ method: 'GET', url: '/payments' });
    expect(response.json()).toEqual([]);
  });
});
