import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';

const SERVICE_NAME = 'agentpay-hsp-backend';
const VERSION = '0.1.0';

/**
 * Builds the HTTP app without starting it, so tests can call routes
 * in-process with `app.inject()` and no open port.
 */
export function buildApp(config: Config): FastifyInstance {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            // Never log secrets, even by accident.
            redact: ['req.headers.authorization', '*.LEDGER_PRIVATE_KEY', '*.signature'],
          },
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: SERVICE_NAME,
    version: VERSION,
    time: new Date().toISOString(),
    hspMerchantNameSet: Boolean(config.HSP_MERCHANT_NAME),
  }));

  return app;
}
