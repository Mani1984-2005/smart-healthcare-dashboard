import path from 'path';
import { fileURLToPath } from 'url';

import { env, validateProductionConfig } from './config/env.js';
import pool, { checkDbConnection } from './config/db.js';
import { UPLOAD_ROOT_DIR } from './middleware/upload.js';
import { terminateOcrWorker } from './services/ocr.service.js';
import { logger } from './utils/logger.js';
import app from './app.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const isMainModule = Boolean(process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE);

// ---------------------------------------------------------------------
// Boot & Graceful Shutdown
// ---------------------------------------------------------------------
let httpServer = null;
let shuttingDown = false;
let shutdownPromise = null;

export function __resetLifecycleForTests() {
  shuttingDown = false;
  shutdownPromise = null;
}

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

export async function gracefulShutdown(
  signal,
  {
    exitCode = 0,
    exitFn = (code) => process.exit(code),
    server = httpServer,
    dbPool = pool,
    terminateOcrFn = terminateOcrWorker,
    timeoutMs = 10000,
    ocrTerminateTimeoutMs = 3000,
  } = {}
) {
  if (shuttingDown && shutdownPromise) {
    return shutdownPromise;
  }
  shuttingDown = true;
  logger.info(`Received ${signal}; starting graceful shutdown...`);

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    exitFn(1);
  }, timeoutMs);
  forceTimer.unref?.();

  shutdownPromise = (async () => {
    try {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      await Promise.race([
        Promise.resolve(terminateOcrFn()).catch((err) => {
          logger.warn('OCR worker termination failed during shutdown', {
            error: err?.message || String(err),
          });
        }),
        new Promise((resolve) => {
          const t = setTimeout(resolve, ocrTerminateTimeoutMs);
          t.unref?.();
        }),
      ]);
      await dbPool.end();
      clearTimeout(forceTimer);
      logger.info('Graceful shutdown completed cleanly.');
      exitFn(exitCode);
    } catch (err) {
      clearTimeout(forceTimer);
      logger.error('Error during graceful shutdown', { error: err.message });
      exitFn(1);
    }
  })();

  return shutdownPromise;
}

export function handleUncaughtException(err, deps = {}) {
  logger.error('Uncaught exception — initiating shutdown', {
    error: err?.message || String(err),
    stack: err?.stack,
  });
  return gracefulShutdown('uncaughtException', { exitCode: 1, ...deps });
}

if (isMainModule) {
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
    handleUncaughtException(err);
  });
}

export default app;
