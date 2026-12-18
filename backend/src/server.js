import path from 'path';

import { env, validateProductionConfig } from './config/env.js';
import pool, { checkDbConnection } from './config/db.js';
import { UPLOAD_ROOT_DIR } from './middleware/upload.js';
import { logger } from './utils/logger.js';
import app from './app.js';

// ---------------------------------------------------------------------
// Boot & Graceful Shutdown
// ---------------------------------------------------------------------
let httpServer = null;
let shuttingDown = false;

async function start() {
  const prodValidation = validateProductionConfig();
  if (prodValidation.warnings.length) {
    prodValidation.warnings.forEach((w) => logger.warn(`Production config warning: ${w}`));
  }
  if (!prodValidation.ok) {
    prodValidation.errors.forEach((e) => logger.error(`Production config error: ${e}`));
    throw new Error(`Invalid production configuration: ${prodValidation.errors.join(' ')}`);
  }

  try {
    await checkDbConnection();
  } catch (err) {
    logger.error('Could not connect to PostgreSQL on startup', { error: err.message });
    logger.warn('Server will still start — fix DB config and run `npm run migrate`.');
  }

  httpServer = app.listen(env.port, () => {
    const reqTimeout = Number(process.env.REQUEST_TIMEOUT_MS || 30000);
    if (Number.isFinite(reqTimeout) && reqTimeout > 0) {
      httpServer.requestTimeout = reqTimeout;
    }
    logger.info(`🚀 Medicare Pro API listening on port ${env.port} [${env.nodeEnv}]`);
    logger.info(`   Legacy upload storage (private, API-gated): ${path.relative(process.cwd(), UPLOAD_ROOT_DIR)}`);
  });
}

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}; starting graceful shutdown...`);

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10000);
  forceTimer.unref?.();

  try {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await pool.end();
    logger.info('Graceful shutdown completed cleanly.');
    process.exit(0);
  } catch (err) {
    logger.error('Error during graceful shutdown', { error: err.message });
    process.exit(1);
  }
}

start().catch((err) => {
  logger.error('Server startup failed', { error: err.message });
  process.exit(1);
});

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason: String(reason) });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { error: err.message, stack: err.stack });
});

export default app;
