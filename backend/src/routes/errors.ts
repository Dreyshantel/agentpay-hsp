import type { FastifyInstance } from 'fastify';
import { HspAccessError, HspMissingToolsError, HspToolError } from '../hsp/client.ts';
import {
  ConfirmationMismatchError,
  FlowPreconditionError,
  HspResponseError,
  HspSchemaError,
  QuoteExpiredError,
} from '../hsp/payment-flow.ts';
import { IllegalTransitionError } from '../orchestrator/state-machine.ts';

/**
 * Turns known errors into clear HTTP answers with a stable `error` code the UI can act on.
 * HSP's own text is passed through as `detail`, unchanged.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((rawError, request, reply) => {
    const error = rawError instanceof Error ? rawError : new Error(String(rawError));
    const send = (status: number, code: string, extra: Record<string, unknown> = {}) =>
      reply.code(status).send({ error: code, message: error.message, ...extra });

    if (error instanceof HspAccessError) return send(503, 'hsp_not_allowlisted');
    if (error instanceof HspMissingToolsError)
      return send(502, 'hsp_missing_tools', { missing: error.missing });
    if (error instanceof QuoteExpiredError) return send(409, 'quote_expired');
    if (error instanceof ConfirmationMismatchError) return send(409, 'confirmation_mismatch');
    if (error instanceof FlowPreconditionError) return send(409, 'precondition_failed');
    if (error instanceof IllegalTransitionError)
      return send(409, 'illegal_transition', { from: error.from, to: error.to });
    if (error instanceof HspToolError)
      return send(502, 'hsp_tool_error', { tool: error.tool, detail: error.rawText });
    if (error instanceof HspResponseError)
      return send(502, 'hsp_unexpected_response', { detail: error.raw });
    if (error instanceof HspSchemaError) return send(502, 'hsp_schema_mismatch');

    const validation = (rawError as { validation?: unknown }).validation;
    if (validation) return send(400, 'invalid_request');

    request.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: 'internal_error', message: 'Unexpected server error' });
  });
}
