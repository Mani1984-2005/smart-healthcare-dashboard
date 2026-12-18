export const PROTECTED_DB_NAME = 'medicare_pro';

/**
 * Extracts and validates the database name from a postgres:// or postgresql:// URL.
 */
export function extractDatabaseNameFromUrl(rawUrl, varName = 'DATABASE_URL') {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${varName} format.`);
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error(`${varName} must use postgres:// or postgresql:// scheme.`);
  }
  const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0].trim();
  if (!dbName) {
    throw new Error(`${varName} must include a target database name.`);
  }
  return dbName;
}

/**
 * Enforces automated test isolation before any application modules or `.env`
 * files are loaded. Rejects any configuration targeting `medicare_pro` and
 * defaults automated tests to in-memory PGlite (`PGLITE_DATA_DIR=memory://`).
 */
export function assertSafeTestDatabaseConfig(envObj = process.env) {
  envObj.NODE_ENV = 'test';

  const testDbUrl = (envObj.TEST_DATABASE_URL || '').trim();
  const dbUrl = (envObj.DATABASE_URL || '').trim();
  const pgDb = (envObj.PGDATABASE || '').trim();
  const explicitDbMode = (envObj.DB_MODE || '').trim().toLowerCase();

  if (testDbUrl) {
    const dbName = extractDatabaseNameFromUrl(testDbUrl, 'TEST_DATABASE_URL');
    if (dbName.toLowerCase() === PROTECTED_DB_NAME) {
      throw new Error(
        `Test isolation guard: TEST_DATABASE_URL cannot target protected database "${PROTECTED_DB_NAME}".`
      );
    }
    envObj.DATABASE_URL = testDbUrl;
    envObj.DB_MODE = 'postgres';
    return { mode: 'postgres', database: dbName };
  }

  if (dbUrl) {
    const dbName = extractDatabaseNameFromUrl(dbUrl, 'DATABASE_URL');
    if (dbName.toLowerCase() === PROTECTED_DB_NAME) {
      throw new Error(
        `Test isolation guard: DATABASE_URL cannot target protected database "${PROTECTED_DB_NAME}".`
      );
    }
  }

  if (pgDb && pgDb.toLowerCase() === PROTECTED_DB_NAME) {
    throw new Error(
      `Test isolation guard: PGDATABASE="${PROTECTED_DB_NAME}" is forbidden in test mode.`
    );
  }

  if (explicitDbMode === 'postgres') {
    if (!dbUrl && !pgDb) {
      throw new Error(
        'Test isolation guard: DB_MODE=postgres in test mode requires an explicit non-medicare_pro TEST_DATABASE_URL or PGDATABASE.'
      );
    }
    return { mode: 'postgres', database: pgDb || extractDatabaseNameFromUrl(dbUrl, 'DATABASE_URL') };
  }

  // Default to isolated in-memory PGlite for each test worker process.
  envObj.DB_MODE = 'pglite';
  envObj.PGLITE_DATA_DIR = 'memory://';
  return { mode: 'pglite', dataDir: 'memory://' };
}

assertSafeTestDatabaseConfig(process.env);
