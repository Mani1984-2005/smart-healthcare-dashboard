import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import pool from '../config/db.js';
import { logger } from '../utils/logger.js';
import {
  STANDARD_SCHEMA_FILES as SHARED_STANDARD_SCHEMA_FILES,
  LEGACY_RECONCILE_SCHEMA_FILES,
} from './schemaFiles.js';

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const THIS_FILE = fileURLToPath(import.meta.url);

// Ordered schema/migration set shared with embedded PGlite (see schemaFiles.js):
// 'schema.sql', 'schema_ai.sql', 'schema_enterprise.sql', 'schema_workflow.sql',
// 'ocr_schema.sql', 'schema_multitenant.sql', 'schema_appointments.sql',
// 'migration_reschedule_idempotency.sql', 'migration_perf_indexes.sql',
// 'migration_prescriptions_perf_indexes.sql'
export const STANDARD_SCHEMA_FILES = SHARED_STANDARD_SCHEMA_FILES;

const LEDGER_DDL = `
  CREATE TABLE IF NOT EXISTS public.custom_sql_migrations (
    id         TEXT PRIMARY KEY,
    filename   VARCHAR(255) NOT NULL,
    checksum   VARCHAR(64) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`;

function computeChecksum(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Strips standalone leading `BEGIN;` and trailing `COMMIT;` wrappers so that
 * `migrate.js` remains the single transaction owner per migration file.
 */
function stripOuterTransaction(sql) {
  return sql
    .replace(/^\s*BEGIN\s*;\s*/i, '')
    .replace(/\s*COMMIT\s*;\s*$/i, '');
}

/**
 * Runs database migrations with one dedicated PostgreSQL client and explicit
 * BEGIN / COMMIT / ROLLBACK transaction per SQL file, recording applied
 * migrations in `public.custom_sql_migrations` (never touching `_prisma_migrations`).
 */
export async function runMigrations(dbPool = pool, schemaDir = __dirname) {
  let filesToRun = STANDARD_SCHEMA_FILES;

  const probeClient = await dbPool.connect();
  try {
    const legacyIntPatients = await probeClient.query(
      `SELECT data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'patients' AND column_name = 'id'`
    );
    if (legacyIntPatients.rows[0]?.data_type === 'integer') {
      filesToRun = LEGACY_RECONCILE_SCHEMA_FILES;
    }
  } finally {
    probeClient.release();
  }

  const filesApplied = [];
  const filesSkipped = [];
  logger.info('Running database migration...');

  for (const file of filesToRun) {
    const sqlPath = path.join(schemaDir, file);
    if (!fs.existsSync(sqlPath)) continue;

    const rawSql = fs.readFileSync(sqlPath, 'utf-8');
    const checksum = computeChecksum(rawSql);
    const sql = stripOuterTransaction(rawSql);
    const client = await dbPool.connect();

    try {
      await client.query('BEGIN');
      await client.query(LEDGER_DDL);

      const existing = await client.query(
        `SELECT checksum FROM public.custom_sql_migrations WHERE id = $1`,
        [file]
      );

      if (existing.rows.length > 0) {
        const recordedChecksum = existing.rows[0].checksum;
        if (recordedChecksum !== checksum) {
          throw new Error(
            `Migration checksum mismatch for "${file}": recorded ${recordedChecksum}, current ${checksum}. Refusing to proceed.`
          );
        }
        logger.info(`  ✓ skipping already-applied ${file}`);
        await client.query('COMMIT');
        filesSkipped.push(file);
        continue;
      }

      logger.info(`  → applying ${file}`);
      await client.query(sql);
      await client.query(
        `INSERT INTO public.custom_sql_migrations (id, filename, checksum) VALUES ($1, $2, $3)`,
        [file, file, checksum]
      );
      await client.query('COMMIT');
      filesApplied.push(file);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        logger.error('Migration rollback failed', { file, error: rollbackErr.message });
      }
      throw err;
    } finally {
      client.release();
    }
  }

  logger.info('✅ Migration complete. Schema is up to date.');
  return { filesApplied, filesSkipped };
}

export function resolveMigrationCredentials(envObj = process.env, options = {}) {
  const isProd = (envObj.NODE_ENV || '').trim().toLowerCase() === 'production';
  const merged = { ...envObj };

  const explicitEnvFile = (merged.MIGRATOR_ENV_FILE || '').trim();
  const defaultLocalEnvPath = options.defaultLocalEnvPath || null;

  if (explicitEnvFile) {
    if (!fs.existsSync(explicitEnvFile)) {
      throw new Error(`Migration failed closed: MIGRATOR_ENV_FILE not found at "${explicitEnvFile}".`);
    }
    const parsed = dotenv.parse(fs.readFileSync(explicitEnvFile, 'utf8'));
    for (const key of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'DATABASE_URL']) {
      if (parsed[key] !== undefined && String(parsed[key]).trim() !== '') {
        merged[key] = parsed[key];
      }
    }
  } else if (
    !isProd &&
    defaultLocalEnvPath &&
    !(merged.PGPASSWORD_FILE || '').trim() &&
    !(merged.MIGRATOR_PASSWORD_FILE || '').trim() &&
    fs.existsSync(defaultLocalEnvPath)
  ) {
    const parsed = dotenv.parse(fs.readFileSync(defaultLocalEnvPath, 'utf8'));
    for (const key of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'DATABASE_URL']) {
      if (parsed[key] !== undefined && String(parsed[key]).trim() !== '') {
        merged[key] = parsed[key];
      }
    }
  }

  const passwordFile = (merged.MIGRATOR_PASSWORD_FILE || merged.PGPASSWORD_FILE || '').trim();
  if (passwordFile) {
    if (!fs.existsSync(passwordFile)) {
      throw new Error(`Migration failed closed: password secret file not found at "${passwordFile}".`);
    }
    const fileSecret = fs.readFileSync(passwordFile, 'utf8').replace(/\r?\n$/, '');
    if (!fileSecret.trim()) {
      throw new Error(`Migration failed closed: password secret file "${passwordFile}" is empty.`);
    }
    merged.PGPASSWORD = fileSecret;
  }

  const databaseUrl = (merged.MIGRATOR_DATABASE_URL || merged.DATABASE_URL || '').trim();
  const user = (merged.MIGRATOR_PGUSER || merged.PGUSER || '').trim();
  const password = merged.MIGRATOR_PGPASSWORD ?? merged.PGPASSWORD ?? '';
  const host = (merged.PGHOST || 'localhost').trim();
  const port = merged.PGPORT ? Number(merged.PGPORT) : 5432;
  const database = (merged.PGDATABASE || 'medicare_pro').trim();

  if (isProd) {
    if (databaseUrl) {
      let parsedUrl;
      try {
        parsedUrl = new URL(databaseUrl);
      } catch {
        throw new Error('Migration failed closed: invalid DATABASE_URL format.');
      }
      const urlUser = decodeURIComponent(parsedUrl.username || '');
      if (!urlUser || urlUser === 'medicare_app') {
        throw new Error(
          'Migration failed closed: production migrations cannot use runtime role "medicare_app".'
        );
      }
      return { connectionString: databaseUrl, user: urlUser };
    }

    if (!user || user === 'medicare_app') {
      throw new Error(
        'Migration failed closed: production migrations require dedicated medicare_migrator credentials (cannot fall back to medicare_app).'
      );
    }
    if (!String(password).trim()) {
      throw new Error(
        'Migration failed closed: missing migration password (set PGPASSWORD_FILE / MIGRATOR_PASSWORD_FILE or MIGRATOR_ENV_FILE).'
      );
    }
  }

  if (databaseUrl) {
    return { connectionString: databaseUrl, user: user || null };
  }

  if (!user || !String(password).trim()) {
    throw new Error(
      'Migration failed closed: missing PostgreSQL migration credentials (PGUSER/PGPASSWORD, PGPASSWORD_FILE, or MIGRATOR_ENV_FILE).'
    );
  }

  return { host, port, user, password, database };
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
    await runMigrations(cliPool);
  } catch (err) {
    logger.error('❌ Migration failed', { error: err.message });
    process.exitCode = 1;
  } finally {
    if (cliPool) {
      await cliPool.end();
    }
    await pool.end();
  }
}
