import { erc20Abi, parseEventLogs, type Hash, type TransactionReceipt } from 'viem';

/**
 * Independent check of an HSP settlement: we read the transaction receipt from the
 * chain ourselves and look for the ERC-20 Transfer that the payment authorized.
 * HSP's "payment-safe" status is not taken on trust; this is the evidence the judges
 * (and the selling agent) can re-check.
 */
export type SettlementExpectation = {
  txHash: string;
  token: string;
  payer: string;
  payee: string;
  /** token_total_raw from prepare_payment (raw units). */
  amountRaw: string;
  /**
   * When HSP advanced the gas fee, token_total_raw is the transfer amount; when the payer
   * bears it, the authorization may include the fee. We accept a transfer to the payee of at
   * least `minimumToPayeeRaw` (defaults to amountRaw) and report what actually moved.
   */
  minimumToPayeeRaw?: string;
};

export type VerificationResult = {
  verified: boolean;
  reasons: string[];
  blockNumber: string | null;
  transferredToPayeeRaw: string;
};

/** Anything that can fetch a receipt (a viem PublicClient in production, a stub in tests). */
export type ReceiptSource = {
  getTransactionReceipt: (args: { hash: Hash }) => Promise<TransactionReceipt>;
};

export async function verifySettlement(
  source: ReceiptSource,
  expected: SettlementExpectation,
): Promise<VerificationResult> {
  const reasons: string[] = [];
  if (!/^0x[0-9a-fA-F]{64}$/.test(expected.txHash)) {
    return {
      verified: false,
      reasons: [`"${expected.txHash}" is not a transaction hash`],
      blockNumber: null,
      transferredToPayeeRaw: '0',
    };
  }

  let receipt: TransactionReceipt;
  try {
    receipt = await source.getTransactionReceipt({ hash: expected.txHash as Hash });
  } catch (error) {
    return {
      verified: false,
      reasons: [
        `Receipt not available yet: ${error instanceof Error ? error.message : String(error)}`,
      ],
      blockNumber: null,
      transferredToPayeeRaw: '0',
    };
  }

  if (receipt.status !== 'success') reasons.push(`Transaction status is ${receipt.status}`);

  const transfers = parseEventLogs({
    abi: erc20Abi,
    eventName: 'Transfer',
    logs: receipt.logs,
  }).filter((log) => log.address.toLowerCase() === expected.token.toLowerCase());
  if (transfers.length === 0)
    reasons.push(`No Transfer of token ${expected.token} in this transaction`);

  const toPayee = transfers
    .filter(
      (log) =>
        log.args.from.toLowerCase() === expected.payer.toLowerCase() &&
        log.args.to.toLowerCase() === expected.payee.toLowerCase(),
    )
    .reduce((sum, log) => sum + log.args.value, 0n);

  const minimum = BigInt(expected.minimumToPayeeRaw ?? expected.amountRaw);
  if (transfers.length > 0 && toPayee === 0n) {
    reasons.push(`No Transfer from payer ${expected.payer} to payee ${expected.payee}`);
  } else if (toPayee > 0n && toPayee < minimum) {
    reasons.push(`Payee received ${toPayee} raw units, expected at least ${minimum}`);
  }

  return {
    verified: reasons.length === 0,
    reasons:
      reasons.length === 0 ? [`Payee received ${toPayee} raw units from the payer`] : reasons,
    blockNumber: receipt.blockNumber.toString(),
    transferredToPayeeRaw: toPayee.toString(),
  };
}
