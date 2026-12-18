import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import defaultPool from '../backend/src/config/db.js';
import { resolveMigrationCredentials } from '../backend/src/db/migrate.js';
import { cleanupExpiredRescheduleIdempotency } from '../backend/src/services/appointments.service.js';
import { logger } from '../backend/src/utils/logger.js';

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { Pool } = require('pg');
const THIS_FILE = fileURLToPath(import.meta.url);

function parseBatchSize(argv) {
  const idx = argv.indexOf('--batch-size');
  if (idx !== -1 && argv[idx + 1]) {
    const parsed = Number.parseInt(argv[idx + 1], 10);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return 500;
}

const isCliEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE);

if (isCliEntry) {
  let cliPool = null;
  try {
    const isProd = (process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
    const defaultLocalEnvPath =
      !isProd && process.platform === 'win32'
        ? 'E:\\MediCare-Secrets\\.medicare_migrator.env'
        : null;
    const creds = resolveMigrationCredentials(process.env, { defaultLocalEnvPath });
    cliPool = new Pool(creds);
    const batchSize = parseBatchSize(process.argv.slice(2));
    const result = await cleanupExpiredRescheduleIdempotency(cliPool, { batchSize });
    logger.info('Idempotency cleanup completed', result);
    console.log(JSON.stringify({ success: true, ...result }));
  } catch (err) {
    logger.error('Idempotency cleanup failed', { error: err.message });
    process.exitCode = 1;
  } finally {
    if (cliPool) {
      await cliPool.end();
    }
    await defaultPool.end();
  }
}
