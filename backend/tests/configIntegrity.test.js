import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  REPO_ROOT,
  parsePort,
  validateProductionConfig,
  isProductionEnv,
} from '../src/config/env.js';
import { getDatabaseSelectionConfig } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(__dirname, '..');
const ENV_MODULE_URL = pathToFileURL(path.join(BACKEND_DIR, 'src/config/env.js')).href;
const DB_MODULE_URL = pathToFileURL(path.join(BACKEND_DIR, 'src/config/db.js')).href;
const TEST_ENV_HELPER_URL = pathToFileURL(path.join(BACKEND_DIR, 'tests/helpers/testEnv.js')).href;
const UPLOAD_MODULE_URL = pathToFileURL(path.join(BACKEND_DIR, 'src/middleware/upload.js')).href;
const PRIVATE_STORAGE_URL = pathToFileURL(path.join(BACKEND_DIR, 'src/services/privateStorage.service.js')).href;

const TRACKED_ENV_KEYS = [
  'NODE_ENV',
  'DB_MODE',
  'DATABASE_URL',
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
  'BACKEND_PORT',
  'PORT',
  'AUTH_ENABLED',
  'KEYCLOAK_JWKS_URI',
  'KEYCLOAK_ISSUER',
  'KEYCLOAK_AUDIENCE',
  'STRICT_TENANT_ISOLATION',
  'CLIENT_ORIGIN',
];

const SAVED_ENV = Object.fromEntries(TRACKED_ENV_KEYS.map((k) => [k, process.env[k]]));

function restoreTrackedEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    if (SAVED_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = SAVED_ENV[key];
  }
}

describe('Phase 2.7 Configuration & Database Integrity', () => {
  afterEach(() => {
    restoreTrackedEnv();
  });

  it('1. Loads root .env deterministically regardless of cwd (root vs backend)', () => {
    const script = `
      import { env } from ${JSON.stringify(ENV_MODULE_URL)};
      console.log(JSON.stringify({ host: env.db.host, port: env.db.port, database: env.db.database, user: env.db.user }));
    `;
    const cleanEnv = { ...process.env };
    delete cleanEnv.PGHOST;
    delete cleanEnv.PGPORT;
    delete cleanEnv.PGUSER;
    delete cleanEnv.PGPASSWORD;
    delete cleanEnv.PGDATABASE;

    const fromRoot = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: REPO_ROOT,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );
    const fromBackend = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: BACKEND_DIR,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );

    assert.deepEqual(fromBackend, fromRoot);
    assert.equal(fromBackend.database, 'medicare_pro');
  });

  it('2. Preserves explicit shell environment overrides over root .env', () => {
    const script = `
      import { env } from ${JSON.stringify(ENV_MODULE_URL)};
      console.log(JSON.stringify({ database: env.db.database, host: env.db.host }));
    `;
    const out = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: BACKEND_DIR,
        env: { ...process.env, PGDATABASE: 'shell_override_db', PGHOST: '10.0.0.99' },
        encoding: 'utf8',
      }).trim()
    );
    assert.equal(out.database, 'shell_override_db');
    assert.equal(out.host, '10.0.0.99');
  });

  it('3. Supports DATABASE_URL connection selection with precedence over PG* vars', () => {
    process.env.DATABASE_URL = 'postgresql://appuser:secret@db.internal:5433/medicare_pro_test';
    process.env.PGHOST = '127.0.0.1';
    delete process.env.DB_MODE;

    const selection = getDatabaseSelectionConfig();
    assert.equal(selection.hasExplicitExternalPgConfig, true);
    assert.equal(selection.allowEmbeddedFallback, false);
    assert.equal(selection.databaseUrl, 'postgresql://appuser:secret@db.internal:5433/medicare_pro_test');
  });

  it('4. Rejects explicit external PostgreSQL configuration when PGPASSWORD is missing and DATABASE_URL is unset', () => {
    const script = `
      import pool from ${JSON.stringify(DB_MODULE_URL)};
      await pool.query('SELECT 1');
    `;
    const cleanEnv = { ...process.env, PGHOST: '127.0.0.1', PGDATABASE: 'medicare_pro_test', PGPASSWORD: '' };
    delete cleanEnv.DATABASE_URL;
    delete cleanEnv.TEST_DATABASE_URL;
    delete cleanEnv.DB_MODE;

    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: BACKEND_DIR,
      env: cleanEnv,
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /PGPASSWORD is required/i);
  });

  it('5. Prohibits DB_MODE=pglite in production (both in config validation and pool resolution)', async () => {
    process.env.NODE_ENV = ' PRODUCTION ';
    assert.equal(isProductionEnv(), true);
    process.env.DB_MODE = 'pglite';
    process.env.AUTH_ENABLED = 'true';
    process.env.KEYCLOAK_JWKS_URI = 'https://sso.example.org/certs';
    process.env.PGPASSWORD = 'strong-prod-password';
    process.env.CLIENT_ORIGIN = 'https://app.example.org';

    const validation = validateProductionConfig();
    assert.equal(validation.ok, false);
    assert.ok(validation.errors.some((e) => /DB_MODE=pglite/i.test(e)));

    const script = `
      import pool from ${JSON.stringify(DB_MODULE_URL)};
      await pool.query('SELECT 1');
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: BACKEND_DIR,
      env: { ...process.env, NODE_ENV: 'production', DB_MODE: 'pglite' },
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /DB_MODE=pglite is prohibited in production/i);
  });

  it('6. Prevents silent fallback to PGlite when external PostgreSQL is explicitly configured', () => {
    process.env.NODE_ENV = 'development';
    process.env.PGHOST = '127.0.0.1';
    process.env.PGPORT = '59999'; // unreachable port
    delete process.env.DB_MODE;

    const selection = getDatabaseSelectionConfig();
    assert.equal(selection.hasExplicitExternalPgConfig, true);
    assert.equal(selection.allowEmbeddedFallback, false);
  });

  it('7. Validates ports (1-65535) and Keycloak/CORS URLs', () => {
    assert.equal(parsePort('5000', 5000, 'PORT'), 5000);
    assert.throws(() => parsePort('0', 5000, 'PORT'), /1 and 65535/);
    assert.throws(() => parsePort('70000', 5000, 'BACKEND_PORT'), /1 and 65535/);
    assert.throws(() => parsePort('abc', 5000, 'PGPORT'), /1 and 65535/);

    process.env.NODE_ENV = 'production';
    process.env.AUTH_ENABLED = 'true';
    process.env.PGPASSWORD = 'strong-prod-password';
    process.env.KEYCLOAK_JWKS_URI = 'not-a-valid-url';
    process.env.KEYCLOAK_ISSUER = 'ftp://invalid-scheme.example.org';
    process.env.CLIENT_ORIGIN = 'not-a-url';
    process.env.PORT = '99999';

    const res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /PORT/.test(e)));
    assert.ok(res.errors.some((e) => /KEYCLOAK_JWKS_URI/.test(e)));
    assert.ok(res.errors.some((e) => /KEYCLOAK_ISSUER/.test(e)));
    assert.ok(res.errors.some((e) => /CLIENT_ORIGIN/.test(e)));
  });

  it('8. Fails server startup in production when configuration validation fails', () => {
    const serverPath = path.join(BACKEND_DIR, 'src/server.js');
    const res = spawnSync(process.execPath, [serverPath], {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AUTH_ENABLED: 'false',
        PGPASSWORD: 'postgres',
        CLIENT_ORIGIN: '*',
      },
      encoding: 'utf8',
      timeout: 8000,
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /Invalid production configuration/i);
  });

  it('9. Resolves upload and private storage paths identically from root and backend cwd', () => {
    const script = `
      import { UPLOAD_ROOT_DIR } from ${JSON.stringify(UPLOAD_MODULE_URL)};
      import { getPrivateStorageRoot } from ${JSON.stringify(PRIVATE_STORAGE_URL)};
      console.log(JSON.stringify({ upload: UPLOAD_ROOT_DIR, priv: getPrivateStorageRoot() }));
    `;
    const cleanEnv = { ...process.env };
    delete cleanEnv.UPLOAD_DIR;
    delete cleanEnv.PRIVATE_STORAGE_DIR;

    const fromRoot = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: REPO_ROOT,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );
    const fromBackend = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: BACKEND_DIR,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );

    assert.deepEqual(fromBackend, fromRoot);
    assert.equal(fromBackend.upload, path.join(REPO_ROOT, 'uploads'));
    assert.equal(fromBackend.priv, path.join(REPO_ROOT, 'private-prescription-uploads'));
  });

  it('10. Default test execution selects isolated in-memory PGlite and root .env does not override NODE_ENV/DB_MODE', () => {
    const script = `
      import ${JSON.stringify(TEST_ENV_HELPER_URL)};
      import { env } from ${JSON.stringify(ENV_MODULE_URL)};
      import { getDatabaseSelectionConfig } from ${JSON.stringify(DB_MODULE_URL)};
      const sel = getDatabaseSelectionConfig();
      console.log(JSON.stringify({
        nodeEnv: process.env.NODE_ENV,
        dbMode: process.env.DB_MODE,
        pgliteDir: process.env.PGLITE_DATA_DIR,
        forcePglite: sel.forceEmbeddedPglite,
        isProd: sel.isProd,
        envDb: env.db.database,
      }));
    `;
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_ENV;
    delete cleanEnv.DB_MODE;
    delete cleanEnv.PGLITE_DATA_DIR;
    delete cleanEnv.DATABASE_URL;
    delete cleanEnv.TEST_DATABASE_URL;
    delete cleanEnv.PGDATABASE;

    const out = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: BACKEND_DIR,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );

    assert.equal(out.nodeEnv, 'test');
    assert.equal(out.dbMode, 'pglite');
    assert.equal(out.pgliteDir, 'memory://');
    assert.equal(out.forcePglite, true);
    assert.equal(out.isProd, false);
  });

  it('11. Rejects PGDATABASE=medicare_pro in test mode', () => {
    const script = `
      import { assertSafeTestDatabaseConfig } from ${JSON.stringify(TEST_ENV_HELPER_URL)};
      assertSafeTestDatabaseConfig(process.env);
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: BACKEND_DIR,
      env: { ...process.env, PGDATABASE: 'medicare_pro' },
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /PGDATABASE="medicare_pro" is forbidden/i);
  });

  it('12. Rejects DATABASE_URL and TEST_DATABASE_URL pointing to medicare_pro', () => {
    const script = `
      import { assertSafeTestDatabaseConfig } from ${JSON.stringify(TEST_ENV_HELPER_URL)};
      assertSafeTestDatabaseConfig(process.env);
    `;

    const resDbUrl = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: BACKEND_DIR,
      env: { ...process.env, DATABASE_URL: 'postgresql://postgres:secret@127.0.0.1:5432/medicare_pro' },
      encoding: 'utf8',
    });
    assert.notEqual(resDbUrl.status, 0);
    assert.match(resDbUrl.stderr + resDbUrl.stdout, /DATABASE_URL cannot target protected database "medicare_pro"/i);

    const resTestUrl = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: BACKEND_DIR,
      env: { ...process.env, TEST_DATABASE_URL: 'postgres://postgres:secret@127.0.0.1:5432/medicare_pro?sslmode=disable' },
      encoding: 'utf8',
    });
    assert.notEqual(resTestUrl.status, 0);
    assert.match(resTestUrl.stderr + resTestUrl.stdout, /TEST_DATABASE_URL cannot target protected database "medicare_pro"/i);
  });

  it('13. Allows an explicit disposable test database via TEST_DATABASE_URL', () => {
    const script = `
      import ${JSON.stringify(TEST_ENV_HELPER_URL)};
      import { getDatabaseSelectionConfig } from ${JSON.stringify(DB_MODULE_URL)};
      const sel = getDatabaseSelectionConfig();
      console.log(JSON.stringify({ dbMode: sel.dbMode, hasUrl: Boolean(sel.databaseUrl), forcePglite: sel.forceEmbeddedPglite }));
    `;
    const cleanEnv = {
      ...process.env,
      TEST_DATABASE_URL: 'postgresql://postgres:secret@127.0.0.1:5432/medicare_pro_test',
    };
    delete cleanEnv.PGDATABASE;

    const out = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: BACKEND_DIR,
        env: cleanEnv,
        encoding: 'utf8',
      }).trim()
    );
    assert.equal(out.dbMode, 'postgres');
    assert.equal(out.hasUrl, true);
    assert.equal(out.forcePglite, false);
  });

  it('14. Production requires explicit OIDC issuer, audience, JWKS URI, strict tenant isolation and auth', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DB_MODE;
    process.env.AUTH_ENABLED = 'true';
    process.env.KEYCLOAK_JWKS_URI = 'https://sso.example.org/realms/medicare/protocol/openid-connect/certs';
    process.env.KEYCLOAK_ISSUER = 'https://sso.example.org/realms/medicare';
    process.env.KEYCLOAK_AUDIENCE = 'medicare-pro-api';
    process.env.STRICT_TENANT_ISOLATION = 'true';
    process.env.PGPASSWORD = 'strong-prod-password';
    process.env.CLIENT_ORIGIN = 'https://app.example.org';

    // A complete, explicit production auth configuration validates cleanly.
    const valid = validateProductionConfig();
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.errors, []);

    // Missing JWKS URI must fail (not merely warn).
    delete process.env.KEYCLOAK_JWKS_URI;
    let res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /KEYCLOAK_JWKS_URI/.test(e)));
    process.env.KEYCLOAK_JWKS_URI = 'https://sso.example.org/realms/medicare/protocol/openid-connect/certs';

    // Missing issuer must fail (previously only a warning).
    delete process.env.KEYCLOAK_ISSUER;
    res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /KEYCLOAK_ISSUER/.test(e)));
    process.env.KEYCLOAK_ISSUER = 'https://sso.example.org/realms/medicare';

    // Missing explicit audience must fail (default must not conceal misconfiguration).
    delete process.env.KEYCLOAK_AUDIENCE;
    res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /KEYCLOAK_AUDIENCE/.test(e)));
    process.env.KEYCLOAK_AUDIENCE = 'medicare-pro-api';

    // Strict tenant isolation explicitly disabled must fail.
    process.env.STRICT_TENANT_ISOLATION = 'false';
    res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /STRICT_TENANT_ISOLATION/.test(e)));
    process.env.STRICT_TENANT_ISOLATION = 'true';

    // Authentication disabled must fail.
    process.env.AUTH_ENABLED = 'false';
    res = validateProductionConfig();
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /AUTH_ENABLED/.test(e)));

    // Non-production preserves legacy behaviour: none of these are required
    // (staged legacy NULL-tenant migration stays possible outside production).
    process.env.NODE_ENV = 'development';
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
    delete process.env.KEYCLOAK_ISSUER;
    delete process.env.KEYCLOAK_AUDIENCE;
    process.env.STRICT_TENANT_ISOLATION = 'false';
    const dev = validateProductionConfig();
    assert.equal(dev.ok, true);
    assert.deepEqual(dev.errors, []);
  });
});
