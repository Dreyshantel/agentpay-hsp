import { z } from 'zod';
import { parseUsd } from '../policy/money.ts';
import type { Db } from './database.ts';

const Usd = z.string().refine((v) => parseUsd(v) !== undefined, 'must be a USD amount like "1.00"');
const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

/** Spending policy the user controls. Recipients and tokens are added by the system. */
export const PolicySettingsSchema = z.object({
  maxPerPaymentUsd: Usd,
  dailyLimitUsd: Usd,
  humanReviewAboveUsd: Usd,
  duplicateWindowMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60),
  minTimeToExpiryMinutes: z.number().int().min(1).max(120),
});
export type PolicySettings = z.infer<typeof PolicySettingsSchema>;

/** The payment option the user picked from HSP's get_chain_config. */
export const PaymentOptionSchema = z.object({
  network: z.string().min(1),
  chainId: z.number().int().positive(),
  contractAddress: Address,
  coin: z.string().min(1),
  decimals: z.number().int().min(0).max(36),
  protocol: z.enum(['eip3009', 'permit2']),
});

/**
 * Defaults chosen so the demo shows both paths: the $0.50 market snapshot is approved
 * automatically, the $1.00 news digest needs a human review.
 */
export const DEFAULT_POLICY: PolicySettings = {
  maxPerPaymentUsd: '2.00',
  dailyLimitUsd: '10.00',
  humanReviewAboveUsd: '0.75',
  duplicateWindowMinutes: 10,
  minTimeToExpiryMinutes: 3,
};

export class SettingsRepository {
  constructor(private readonly db: Db) {}

  private read(key: string): unknown {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? (JSON.parse(String(row.value)) as unknown) : undefined;
  }

  private write(key: string, value: unknown, now = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now.toISOString());
  }

  policy(): PolicySettings {
    const stored = PolicySettingsSchema.safeParse(this.read('policy'));
    return stored.success ? stored.data : DEFAULT_POLICY;
  }

  setPolicy(value: unknown): PolicySettings {
    const parsed = PolicySettingsSchema.parse(value);
    this.write('policy', parsed);
    return parsed;
  }

  paymentOption(): z.infer<typeof PaymentOptionSchema> | null {
    const stored = PaymentOptionSchema.safeParse(this.read('payment_option'));
    return stored.success ? stored.data : null;
  }

  setPaymentOption(value: unknown) {
    const parsed = PaymentOptionSchema.parse(value);
    this.write('payment_option', parsed);
    return parsed;
  }
}
