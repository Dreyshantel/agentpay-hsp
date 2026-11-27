import { createHash } from 'node:crypto';

/**
 * Builds the Cart Mandate `contents` for HSP's create_order, following
 * "Building a Cart Mandate" in HSP's API docs and the Seoul Agentic Payment Guide:
 * - supported_methods "https://www.x402.org/", x402Version 2
 * - network / chain_id / contract_address / coin come from get_chain_config, never memory
 * - all amounts in USD; no merchant_authorization (HSP signs on its side for the MCP flow)
 */

/** One payment option, copied from get_chain_config's response. */
export type PaymentOption = {
  network: string;
  chainId: number;
  contractAddress: string;
  coin: string;
  decimals: number;
  protocol: 'eip3009' | 'permit2';
};

export type CartInput = {
  /** Our id for the cart (cart_mandate_id, "ID1"). */
  cartId: string;
  /** Our id for the payment request ("ID2"). HSP returns the id it actually uses. */
  paymentRequestId: string;
  merchantName: string;
  payTo: string;
  amountUsd: string;
  itemLabel: string;
  expiresAt: Date;
  option: PaymentOption;
};

export type CartContents = {
  id: string;
  user_cart_confirmation_required: boolean;
  payment_request: {
    method_data: {
      supported_methods: 'https://www.x402.org/';
      data: {
        x402Version: 2;
        network: string;
        chain_id: number;
        contract_address: string;
        pay_to: string;
        coin: string;
      };
    }[];
    details: {
      id: string;
      display_items: { label: string; amount: { currency: 'USD'; value: string } }[];
      total: { label: string; amount: { currency: 'USD'; value: string } };
    };
  };
  cart_expiry: string;
  merchant_name: string;
};

export function buildCartContents(input: CartInput): CartContents {
  const amount = { currency: 'USD' as const, value: input.amountUsd };
  return {
    id: input.cartId,
    user_cart_confirmation_required: true,
    payment_request: {
      method_data: [
        {
          supported_methods: 'https://www.x402.org/',
          data: {
            x402Version: 2,
            network: input.option.network,
            chain_id: input.option.chainId,
            contract_address: input.option.contractAddress,
            pay_to: input.payTo,
            coin: input.option.coin,
          },
        },
      ],
      details: {
        id: input.paymentRequestId,
        // HSP checks that display_items sum to total; one item keeps that exact.
        display_items: [{ label: input.itemLabel, amount }],
        total: { label: 'Total', amount },
      },
    },
    // RFC 3339 without milliseconds, as in HSP's examples.
    cart_expiry: input.expiresAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    merchant_name: input.merchantName,
  };
}

/**
 * HSP's cart_hash: SHA-256 of the RFC 8785-style canonical JSON of `contents`
 * (keys sorted recursively, compact). Used only to cross-check what HSP returns.
 */
export function canonicalCartHash(contents: unknown): string {
  return createHash('sha256').update(canonicalJson(contents)).digest('hex');
}

/** Compact JSON with object keys sorted recursively (RFC 8785-style for our plain data). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
  }
  return sorted;
}
