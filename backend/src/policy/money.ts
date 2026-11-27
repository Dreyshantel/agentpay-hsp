/**
 * USD amounts as exact integers of micro-dollars (1 USD = 1_000_000), never floats.
 * 0.1 + 0.2 !== 0.3 in floating point; payment limits must not depend on rounding.
 */
export type MicroUsd = bigint;

const USD_PATTERN = /^(0|[1-9]\d*)(\.\d{1,6})?$/;

/** Parses a decimal USD string such as "1", "0.50" or "12.345678". Returns undefined if invalid. */
export function parseUsd(value: string): MicroUsd | undefined {
  const trimmed = value.trim();
  if (!USD_PATTERN.test(trimmed)) return undefined;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}

/** Formats micro-dollars as a USD string with at least 2 decimals, e.g. 1500000n -> "1.50". */
export function formatUsd(amount: MicroUsd): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / 1_000_000n;
  const fraction = (abs % 1_000_000n)
    .toString()
    .padStart(6, '0')
    .replace(/0{1,4}$/, '');
  return `${negative ? '-' : ''}${whole}.${fraction.padEnd(2, '0')}`;
}
