import { describe, expect, it } from 'vitest';
import {
  evaluatePolicy,
  type PaymentProposal,
  type PolicyConfig,
  type PolicyContext,
} from '../src/policy/engine.ts';
import { formatUsd, parseUsd } from '../src/policy/money.ts';

// Test fixtures. The token is Circle's Sepolia USDC from the hackathon faucet page.
const SELLER = '0x00000000000000000000000000000000000000aa';
const USDC = { chainId: 11155111, address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' };
const NOW = new Date('2026-11-28T10:00:00Z');

const config: PolicyConfig = {
  maxPerPaymentUsd: '5.00',
  dailyLimitUsd: '20.00',
  humanReviewAboveUsd: '2.00',
  allowedRecipients: [SELLER],
  supportedTokens: [USDC],
  duplicateWindowMs: 10 * 60_000,
  minTimeToExpiryMs: 3 * 60_000,
};

const context: PolicyContext = { now: NOW, spentTodayUsd: '0', recentPayments: [] };

function proposal(overrides: Partial<PaymentProposal> = {}): PaymentProposal {
  return {
    payerAgentId: 'research-agent',
    payeeAgentId: 'market-data-agent',
    serviceId: 'btc-daily-report',
    payTo: SELLER,
    amountUsd: '1.00',
    token: USDC,
    expiresAt: '2026-11-28T12:00:00Z',
    ...overrides,
  };
}

const failed = (d: ReturnType<typeof evaluatePolicy>) =>
  d.checks.filter((c) => !c.passed).map((c) => c.rule);

describe('money', () => {
  it('parses and formats exact USD amounts', () => {
    expect(parseUsd('1')).toBe(1_000_000n);
    expect(parseUsd('0.50')).toBe(500_000n);
    expect(parseUsd('12.345678')).toBe(12_345_678n);
    expect(formatUsd(1_500_000n)).toBe('1.50');
    expect(formatUsd(12_345_678n)).toBe('12.345678');
  });

  it('rejects malformed amounts', () => {
    for (const bad of ['', '-1', '1.2345678', 'abc', '01', '1e3', '1,000']) {
      expect(parseUsd(bad)).toBeUndefined();
    }
  });
});

describe('evaluatePolicy', () => {
  it('approves a small payment to an allowed seller', () => {
    const d = evaluatePolicy(proposal(), config, context);
    expect(d.decision).toBe('approve');
    expect(failed(d)).toEqual([]);
    expect(d.summary).toMatch(/still confirm/);
  });

  it('asks for human review above the threshold but within limits', () => {
    const d = evaluatePolicy(proposal({ amountUsd: '3.00' }), config, context);
    expect(d.decision).toBe('needs_human');
    expect(failed(d)).toEqual(['human_review']);
  });

  it('rejects over the per-payment limit', () => {
    const d = evaluatePolicy(proposal({ amountUsd: '5.01' }), config, context);
    expect(d.decision).toBe('reject');
    expect(failed(d)).toContain('max_per_payment');
  });

  it('rejects when the daily limit would be exceeded', () => {
    const d = evaluatePolicy(proposal(), config, { ...context, spentTodayUsd: '19.50' });
    expect(d.decision).toBe('reject');
    expect(failed(d)).toContain('daily_limit');
  });

  it('rejects an unknown recipient, case-insensitively matching known ones', () => {
    expect(
      evaluatePolicy(proposal({ payTo: SELLER.toUpperCase().replace('0X', '0x') }), config, context)
        .decision,
    ).toBe('approve');
    const d = evaluatePolicy(
      proposal({ payTo: '0x00000000000000000000000000000000000000bb' }),
      config,
      context,
    );
    expect(failed(d)).toContain('recipient_allowed');
  });

  it('rejects a token HSP does not support', () => {
    const d = evaluatePolicy(
      proposal({ token: { chainId: 1, address: USDC.address } }),
      config,
      context,
    );
    expect(failed(d)).toContain('token_supported');
  });

  it('rejects expired offers and offers too close to expiry', () => {
    expect(
      failed(evaluatePolicy(proposal({ expiresAt: '2026-11-28T09:59:00Z' }), config, context)),
    ).toContain('offer_not_expired');
    expect(
      failed(evaluatePolicy(proposal({ expiresAt: '2026-11-28T10:01:00Z' }), config, context)),
    ).toContain('offer_not_expired');
    expect(failed(evaluatePolicy(proposal({ expiresAt: 'tomorrow' }), config, context))).toContain(
      'offer_not_expired',
    );
  });

  it('rejects a duplicate inside the window but not outside it', () => {
    const recent = {
      payeeAgentId: 'market-data-agent',
      serviceId: 'btc-daily-report',
      amountUsd: '1.00',
    };
    const inside = {
      ...context,
      recentPayments: [{ ...recent, createdAt: '2026-11-28T09:55:00Z' }],
    };
    const outside = {
      ...context,
      recentPayments: [{ ...recent, createdAt: '2026-11-28T09:00:00Z' }],
    };
    expect(failed(evaluatePolicy(proposal(), config, inside))).toContain('not_duplicate');
    expect(evaluatePolicy(proposal(), config, outside).decision).toBe('approve');
  });

  it('rejects an invalid amount before any other rule', () => {
    const d = evaluatePolicy(proposal({ amountUsd: '-1' }), config, context);
    expect(d.decision).toBe('reject');
    expect(d.checks.map((c) => c.rule)).toEqual(['amount_valid']);
  });

  it('never needs review when a hard rule failed: reject wins', () => {
    const d = evaluatePolicy(proposal({ amountUsd: '9.00' }), config, context);
    expect(d.decision).toBe('reject');
  });
});
