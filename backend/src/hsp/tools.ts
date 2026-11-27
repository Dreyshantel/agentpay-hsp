/**
 * The eight tools the HSP Agentic Payment MCP server must expose, as listed in the
 * HSP Agentic Payment Setup and Execution Guide (revision 2026-10-30).
 * The guide says to stop if any is missing, in particular finalize_payment.
 */
export const HSP_REQUIRED_TOOLS = [
  'get_chain_config',
  'create_order',
  'get_order',
  'prepare_payment',
  'finalize_payment',
  'estimate_fee',
  'submit_payment',
  'query_payment',
] as const;

export type HspToolName = (typeof HSP_REQUIRED_TOOLS)[number];

/**
 * MCP clients may add a prefix to tool names (the guide warns about this), so we
 * match a server tool to a required name by exact name or by a `<prefix>__<name>` /
 * `<prefix>.<name>` / `<prefix>_<name>` suffix.
 */
export function matchToolName(serverName: string, required: HspToolName): boolean {
  if (serverName === required) return true;
  return [`__${required}`, `.${required}`, `_${required}`].some((suffix) =>
    serverName.endsWith(suffix),
  );
}
