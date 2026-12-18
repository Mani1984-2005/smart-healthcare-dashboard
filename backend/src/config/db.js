import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from 'pg';
import { env, isProductionEnv } from './env.js';
import { logger } from '../utils/logger.js';
import { wrapDatabaseOperation } from '../utils/dbError.js';

const { Pool } = pkg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_SCHEMA_DIR = path.resolve(__dirname, '../db');
const DEFAULT_PGLITE_DATA_DIR = path.resolve(__dirname, '../../.pgdata');

const SCHEMA_FILES = [
  'schema.sql',
  'schema_ai.sql',
  'schema_enterprise.sql',
  'schema_workflow.sql',
  'ocr_schema.sql',
  'schema_multitenant.sql',
  'schema_appointments.sql',
];

/**
 * Evaluates external PostgreSQL / PGlite selection dynamically from current env.
 * Precedence: DATABASE_URL > individual PG* variables.
 */
export function getDatabaseSelectionConfig() {
  const dbMode = (process.env.DB_MODE || '').trim().toLowerCase();
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  const hasPgVars = Boolean(
    process.env.PGHOST ||
      process.env.PGPORT ||
      process.env.PGUSER ||
      process.env.PGDATABASE
  );
  const hasExplicitExternalPgConfig = Boolean(
    databaseUrl || hasPgVars || dbMode === 'postgres'
  );
  const forceEmbeddedPglite = dbMode === 'pglite';
  const isProd = isProductionEnv();
  const isTest = (process.env.NODE_ENV || '').trim().toLowerCase() === 'test';
  const allowEmbeddedFallback =
    !hasExplicitExternalPgConfig && !isProd;

  if (isTest && dbMode !== 'pglite') {
    const testUrl = (process.env.TEST_DATABASE_URL || '').trim();
    for (const [varName, raw] of [
      ['TEST_DATABASE_URL', testUrl],
      ['DATABASE_URL', databaseUrl],
    ]) {
      if (raw) {
        let parsed;
        try {
          parsed = new URL(raw);
        } catch {
          throw new Error(`Invalid ${varName} format.`);
        }
        const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0].trim().toLowerCase();
        if (dbName === 'medicare_pro') {
          throw new Error(`Test safety guard: ${varName} cannot target "medicare_pro" in test mode.`);
        }
      }
    }
    const targetDb = (process.env.PGDATABASE || env.db.database || '').trim().toLowerCase();
    if (!databaseUrl && !testUrl && targetDb === 'medicare_pro') {
      throw new Error('Test safety guard: PGDATABASE="medicare_pro" is forbidden in test mode.');
    }
  }

  return {
    dbMode,
    databaseUrl,
    hasExplicitExternalPgConfig,
    forceEmbeddedPglite,
    allowEmbeddedFallback,
    isProd,
  };
}

function createPgPool() {
  const selection = getDatabaseSelectionConfig();

  if (selection.databaseUrl) {
    let parsed;
    try {
      parsed = new URL(selection.databaseUrl);
    } catch {
      throw new Error('Invalid DATABASE_URL format.');
    }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('DATABASE_URL must use postgres:// or postgresql:// scheme.');
    }
    const instance = new Pool({
      connectionString: selection.databaseUrl,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    instance.on('error', (err) => {
      logger.error('Unexpected PostgreSQL pool error', { error: err.message });
    });
    instance.on('connect', () => {
      logger.debug('New PostgreSQL client connected');
    });
    logger.info('🔌 Database backend selected: PostgreSQL (external, via DATABASE_URL)');
    return instance;
  }

  if (selection.hasExplicitExternalPgConfig && !(process.env.PGPASSWORD || '').trim()) {
    throw new Error(
      'PGPASSWORD is required when external PostgreSQL is explicitly configured without DATABASE_URL.'
    );
  }

  const host = (process.env.PGHOST || env.db.host).trim();
  const port = process.env.PGPORT ? Number(process.env.PGPORT) : env.db.port;
  const user = (process.env.PGUSER || env.db.user).trim();
  const password = process.env.PGPASSWORD ?? env.db.password;
  const database = (process.env.PGDATABASE || env.db.database).trim();

  const instance = new Pool({
    host,
    port,
    user,
    password,
    database,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  instance.on('error', (err) => {
    logger.error('Unexpected PostgreSQL pool error', { error: err.message });
  });

  instance.on('connect', () => {
    logger.debug('New PostgreSQL client connected');
  });

  logger.info(`🔌 Database backend selected: PostgreSQL (external, ${host}:${port}/${database})`);
  return instance;
}

function isTcpPortReachable(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function normalizeQueryArgs(args) {
  if (args.length === 0) {
    return { text: '', params: undefined };
  }
  const first = args[0];
  if (first && typeof first === 'object' && typeof first.text === 'string') {
    const values = Array.isArray(first.values)
      ? first.values.map((v) => (v === undefined ? null : v))
      : undefined;
    return { text: first.text, params: values };
  }
  const text = String(first);
  const rawParams = Array.isArray(args[1]) ? args[1] : undefined;
  const params = rawParams
    ? rawParams.map((v) => (v === undefined ? null : v))
    : undefined;
  return { text, params };
}

function formatPgliteResult(res) {
  const rows = Array.isArray(res?.rows) ? res.rows : [];
  const rowCount =
    typeof res?.affectedRows === 'number' && res.affectedRows > 0
      ? res.affectedRows
      : rows.length;
  return {
    rows,
    fields: res?.fields ?? [],
    rowCount,
    command: '',
  };
}

function createEmbeddedPglitePool(pgliteInstance) {
  let active = false;
  const waitQueue = [];

  const acquire = () => {
    if (!active) {
      active = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      waitQueue.push(resolve);
    });
  };

  const releaseLock = () => {
    const next = waitQueue.shift();
    if (next) {
      next();
    } else {
      active = false;
    }
  };

  const execute = async (...args) => {
    const { text, params } = normalizeQueryArgs(args);
    const trimmed = text.trim();

    // Multi-statement DDL scripts without parameters (e.g., migrations)
    if (!params && /;\s*\S/.test(trimmed)) {
      await pgliteInstance.exec(text);
      return { rows: [], fields: [], rowCount: 0, command: '' };
    }

    const res = await pgliteInstance.query(text, params);
    return formatPgliteResult(res);
  };

  return {
    __isPglite: true,
    get totalCount() {
      return 1;
    },
    get idleCount() {
      return active ? 0 : 1;
    },
    get waitingCount() {
      return waitQueue.length;
    },
    on() {
      return this;
    },
    async query(...args) {
      await acquire();
      try {
        return await execute(...args);
      } finally {
        releaseLock();
      }
    },
    async connect() {
      await acquire();
      let released = false;
      const client = {
        __wrappedDbQuery: true,
        query: (...qArgs) => wrapDatabaseOperation(() => execute(...qArgs)),
        release: () => {
          if (released) return;
          released = true;
          releaseLock();
        },
      };
      return client;
    },
    async end() {
      await pgliteInstance.close();
    },
  };
}

async function applyMigrationsToPglite(pgliteInstance) {
  for (const file of SCHEMA_FILES) {
    const sqlPath = path.join(DB_SCHEMA_DIR, file);
    if (!fs.existsSync(sqlPath)) continue;
    const rawSql = fs.readFileSync(sqlPath, 'utf-8');
    // PostgreSQL 13+ (including PGlite) provides gen_random_uuid() natively without pgcrypto.
    const sql = rawSql.replace(
      /CREATE\s+EXTENSION\s+IF\s+NOT\s+EXISTS\s+"?pgcrypto"?\s*;/gi,
      '-- pgcrypto omitted for embedded PostgreSQL (gen_random_uuid is built-in)'
    );
    await pgliteInstance.exec(sql);
  }
}

let activeBackend = null;
let backendInitPromise = null;

async function resolveBackend() {
  if (activeBackend) return activeBackend;
  if (backendInitPromise) return backendInitPromise;

  backendInitPromise = (async () => {
    const selection = getDatabaseSelectionConfig();

    if (selection.forceEmbeddedPglite && selection.isProd) {
      throw new Error('DB_MODE=pglite is prohibited in production.');
    }

    if (!selection.forceEmbeddedPglite) {
      if (!selection.allowEmbeddedFallback) {
        activeBackend = createPgPool();
        return activeBackend;
      }

      const localPgListening = await isTcpPortReachable(env.db.host, env.db.port);
      if (localPgListening) {
        activeBackend = createPgPool();
        return activeBackend;
      }
    }

    const { PGlite } = await import('@electric-sql/pglite');
    const dataDir = process.env.PGLITE_DATA_DIR || DEFAULT_PGLITE_DATA_DIR;
    if (dataDir !== 'memory://') {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    const pglite =
      dataDir === 'memory://' ? new PGlite() : new PGlite(dataDir);
    await pglite.waitReady;
    await applyMigrationsToPglite(pglite);

    logger.info(
      `✅ Embedded PostgreSQL (PGlite) initialized and migrated (${dataDir === 'memory://' ? 'in-memory' : path.relative(process.cwd(), dataDir)})`
    );
    activeBackend = createEmbeddedPglitePool(pglite);
    return activeBackend;
  })();

  try {
    return await backendInitPromise;
  } catch (err) {
    backendInitPromise = null;
    throw err;
  }
}

const pool = {
  get totalCount() {
    return activeBackend?.totalCount ?? 0;
  },
  get idleCount() {
    return activeBackend?.idleCount ?? 0;
  },
  get waitingCount() {
    return activeBackend?.waitingCount ?? 0;
  },
  on(event, listener) {
    if (activeBackend && typeof activeBackend.on === 'function') {
      activeBackend.on(event, listener);
    }
    return this;
  },
  query: (...args) =>
    wrapDatabaseOperation(async () => {
      const backend = await resolveBackend();
      return backend.query(...args);
    }),
  connect: async (...args) => {
    const client = await wrapDatabaseOperation(async () => {
      const backend = await resolveBackend();
      return backend.connect(...args);
    });
    if (client && typeof client.query === 'function' && !client.__wrappedDbQuery) {
      const rawClientQuery = client.query.bind(client);
      client.query = (...qArgs) =>
        wrapDatabaseOperation(() => rawClientQuery(...qArgs));
      client.__wrappedDbQuery = true;
    }
    return client;
  },
  async end() {
    if (activeBackend && typeof activeBackend.end === 'function') {
      await activeBackend.end();
      activeBackend = null;
      backendInitPromise = null;
    }
  },
};

export async function checkDbConnection() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    logger.info('✅ PostgreSQL connection verified');
    return true;
  } finally {
    client.release();
  }
}

export default pool;
