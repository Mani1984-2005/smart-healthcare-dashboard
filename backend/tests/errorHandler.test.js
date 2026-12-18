// backend/tests/errorHandler.test.js
// Focused tests for backend/src/middleware/errorHandler.js and backend/src/utils/dbError.js:
//  - Real PostgreSQL connection outage on /api/patients -> 503 DATABASE_UNAVAILABLE (sanitized in dev & prod)
//  - Arbitrary upstream ECONNREFUSED outside the DB boundary -> NOT classified as DATABASE_UNAVAILABLE
//  - Production 500, 502, 503, 504 responses never leak raw messages, details, or stacks
//  - Server-side logger.error preserves incident diagnostics (stack, causeMessage, causeCode)
//  - 4xx operational errors, PG constraint normalization, and Multer upload errors remain compatible

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import multer from 'multer';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const originalNodeEnv = process.env.NODE_ENV;
const originalAuthEnabled = process.env.AUTH_ENABLED;
const originalJwksUri = process.env.KEYCLOAK_JWKS_URI;
const originalIssuer = process.env.KEYCLOAK_ISSUER;
const originalAudience = process.env.KEYCLOAK_AUDIENCE;
const originalPgHost = process.env.PGHOST;
const originalPgPort = process.env.PGPORT;
const originalDbMode = process.env.DB_MODE;
const originalPgDb = process.env.PGDATABASE;
const originalPgPassword = process.env.PGPASSWORD;

// Point PostgreSQL to an unreachable port BEFORE importing pool/routes so the
// real database-outage test deterministically triggers a genuine pg-pool failure.
process.env.DB_MODE = 'postgres';
process.env.PGHOST = '127.0.0.1';
process.env.PGPORT = '1';
process.env.PGDATABASE = 'medicare_pro_unreachable_test';
process.env.PGPASSWORD = 'test-only-password';

let server;
let jwksServer;
let jwksUri;
let validProdBearerToken;
let baseUrl;
let errorHandler;
let notFoundHandler;
let AppError;
let logger;
let dbError;

before(async () => {
  ({ errorHandler, notFoundHandler } = await import('../src/middleware/errorHandler.js'));
  ({ AppError } = await import('../src/utils/AppError.js'));
  ({ logger } = await import('../src/utils/logger.js'));
  dbError = await import('../src/utils/dbError.js');
  const patientsRoutes = (await import('../src/routes/patients.routes.js')).default;

  const app = express();
  app.use(express.json());

  // Real patient routes wired to the unreachable PostgreSQL pool
  app.use('/api/patients', patientsRoutes);

  app.get('/err/400', (req, res, next) => {
    next(AppError.badRequest('"fullName" is required.'));
  });
  app.get('/err/401', (req, res, next) => {
    next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
  });
  app.get('/err/403', (req, res, next) => {
    next(new AppError('Insufficient permissions.', 403, 'FORBIDDEN'));
  });
  app.get('/err/502-leaky', (req, res, next) => {
    next(
      new AppError(
        'Upstream OCR failed at 10.0.0.8:8001 token=secret123',
        502,
        'UPSTREAM_BAD_GATEWAY',
        { host: '10.0.0.8', secret: 'secret123' }
      )
    );
  });
  app.get('/err/503-auth-required', (req, res, next) => {
    next(
      new AppError(
        'Prescription OCR access is disabled: no verified authentication provider is configured. Provision OIDC/Keycloak and set AUTH_ENABLED=true before enabling patient document access in production.',
        503,
        'AUTH_REQUIRED',
        { envVar: 'AUTH_ENABLED', idp: 'Keycloak' }
      )
    );
  });
  app.get('/err/504-leaky', (req, res, next) => {
    next(
      new AppError(
        'Gateway timeout calling https://internal.local:9443/api?key=abc',
        504,
        'UPSTREAM_TIMEOUT',
        { internalUrl: 'https://internal.local:9443' }
      )
    );
  });
  app.get('/err/500-raw-upstream-econnrefused', (req, res, next) => {
    const err = new Error('connect ECONNREFUSED 10.0.0.9:8001');
    err.code = 'ECONNREFUSED';
    next(err);
  });
  app.get('/err/500-raw-db', (req, res, next) => {
    const err = new Error(
      'connect ECONNREFUSED 127.0.0.1:5432 postgres://admin:supersecret@127.0.0.1:5432/medicare_pro SELECT * FROM patients at /app/applet/backend/src/repositories/patients.repository.js'
    );
    next(err);
  });
  app.get('/err/500-app-internal', (req, res, next) => {
    next(
      AppError.internal('Internal DB password=topsecret failed at /app/backend/db.js', {
        dsn: 'postgres://admin:topsecret@db:5432',
      })
    );
  });
  app.get('/err/pg-23505', (req, res, next) => {
    const err = new Error('duplicate key value violates unique constraint');
    err.code = '23505';
    err.constraint = 'patients_mrn_key';
    next(err);
  });
  app.get('/err/pg-23503', (req, res, next) => {
    const err = new Error('insert or update violates foreign key constraint');
    err.code = '23503';
    err.constraint = 'prescriptions_patient_id_fkey';
    next(err);
  });
  app.get('/err/pg-22P02', (req, res, next) => {
    const err = new Error('invalid input syntax for type uuid');
    err.code = '22P02';
    next(err);
  });
  app.get('/err/multer-size', (req, res, next) => {
    next(new multer.MulterError('LIMIT_FILE_SIZE'));
  });
  app.get('/err/multer-field', (req, res, next) => {
    next(new multer.MulterError('LIMIT_UNEXPECTED_FILE'));
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Local RS256 JWKS server for verifying real authenticated production requests
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = { ...(await exportJWK(publicKey)), kid: 'test-rs256-key', alg: 'RS256', use: 'sig' };
  const jwksApp = express();
  jwksApp.get('/jwks', (req, res) => {
    res.json({ keys: [publicJwk] });
  });
  await new Promise((resolve) => {
    jwksServer = jwksApp.listen(0, '127.0.0.1', resolve);
  });
  jwksUri = `http://127.0.0.1:${jwksServer.address().port}/jwks`;
  validProdBearerToken = await new SignJWT({
    sub: 'prod-doctor-1',
    email: 'doctor@medicare-pro.local',
    name: 'Dr. Production Test',
    realm_access: { roles: ['doctor'] },
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-rs256-key' })
    .setIssuer('https://idp.medicare-pro.test')
    .setAudience('medicare-pro-api')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
});

after(async () => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalAuthEnabled === undefined) delete process.env.AUTH_ENABLED;
  else process.env.AUTH_ENABLED = originalAuthEnabled;
  if (originalJwksUri === undefined) delete process.env.KEYCLOAK_JWKS_URI;
  else process.env.KEYCLOAK_JWKS_URI = originalJwksUri;
  if (originalIssuer === undefined) delete process.env.KEYCLOAK_ISSUER;
  else process.env.KEYCLOAK_ISSUER = originalIssuer;
  if (originalAudience === undefined) delete process.env.KEYCLOAK_AUDIENCE;
  else process.env.KEYCLOAK_AUDIENCE = originalAudience;
  if (originalPgHost === undefined) delete process.env.PGHOST;
  else process.env.PGHOST = originalPgHost;
  if (originalPgPort === undefined) delete process.env.PGPORT;
  else process.env.PGPORT = originalPgPort;
  if (server) await new Promise((resolve) => server.close(resolve));
  if (jwksServer) await new Promise((resolve) => jwksServer.close(resolve));
});

function captureLogs(fn) {
  const warns = [];
  const errors = [];
  const origWarn = logger.warn;
  const origError = logger.error;
  logger.warn = (msg, meta) => warns.push({ msg, meta });
  logger.error = (msg, meta) => errors.push({ msg, meta });
  return Promise.resolve()
    .then(() => fn({ warns, errors }))
    .finally(() => {
      logger.warn = origWarn;
      logger.error = origError;
    });
}

describe('dbError — database boundary classification', () => {
  test('identifies genuine PostgreSQL and socket connection errors at the DB boundary', () => {
    for (const code of ['08001', '08006', '57P01', '57P03', '53300', 'ECONNREFUSED', 'ETIMEDOUT']) {
      const err = Object.assign(new Error('connection error'), { code });
      assert.equal(dbError.isDatabaseConnectionError(err), true, `expected ${code} to classify as DB connection error`);
    }

    const agg = new AggregateError(
      [Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' })],
      ''
    );
    assert.equal(dbError.isDatabaseConnectionError(agg), true);

    const poolTimeout = new Error('timeout exceeded when trying to connect');
    assert.equal(dbError.isDatabaseConnectionError(poolTimeout), true);
  });

  test('does not misclassify SQL/constraint errors, 08P01 protocol_violation, or AppErrors as DatabaseUnavailableError', () => {
    for (const code of ['08P01', '23505', '23503', '22P02', '23502', '42P01', '42601']) {
      const err = Object.assign(new Error('pg query error'), { code });
      assert.equal(dbError.isDatabaseConnectionError(err), false, `${code} must not classify as DB outage`);
    }
    assert.equal(dbError.isDatabaseConnectionError(AppError.badRequest('bad input')), false);
    assert.equal(dbError.isDatabaseConnectionError(new Error('ordinary runtime bug')), false);
  });

  test('rollback failure in createPatient does not mask the original DatabaseUnavailableError and still releases client', async () => {
    const pool = (await import('../src/config/db.js')).default;
    const { createPatient } = await import('../src/services/patients.service.js');
    const origConnect = pool.connect;
    let released = false;

    pool.connect = async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return { rows: [] };
        if (sql === 'ROLLBACK') throw new Error('Connection terminated unexpectedly during rollback');
        const origErr = Object.assign(new Error('terminating connection due to administrator command'), {
          code: '57P01',
        });
        throw origErr;
      },
      release: () => {
        released = true;
      },
    });

    try {
      await assert.rejects(
        () => createPatient({ fullName: 'Rollback Test', gender: 'other' }),
        (err) => {
          assert.equal(err instanceof dbError.DatabaseUnavailableError, true);
          assert.equal(err.statusCode, 503);
          assert.equal(err.code, 'DATABASE_UNAVAILABLE');
          assert.equal(err.cause?.code, '57P01');
          return true;
        }
      );
      assert.equal(released, true, 'DB client must be released even if ROLLBACK fails');
    } finally {
      pool.connect = origConnect;
    }
  });
});

describe('Real database connection outage on /api/patients', () => {
  test('production fails closed with sanitized 503 AUTH_REQUIRED when AUTH_ENABLED=false', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_ENABLED = 'false';
    await captureLogs(async ({ errors }) => {
      const res = await fetch(`${baseUrl}/api/patients?limit=50`);
      assert.equal(res.status, 503);
      const raw = await res.text();
      const json = JSON.parse(raw);
      assert.equal(json.success, false);
      assert.equal(json.error.code, 'AUTH_REQUIRED');
      assert.equal(json.error.message, 'Service authentication is not configured.');
      assert.ok(!raw.includes('Keycloak'));
      assert.ok(!raw.includes('AUTH_ENABLED'));
      assert.equal(errors.length, 1);
    });
  });

  test('GET and POST /api/patients return sanitized 503 DATABASE_UNAVAILABLE in production (authenticated via JWKS) and development while logging diagnostics', async () => {
    for (const envMode of ['production', 'development']) {
      process.env.NODE_ENV = envMode;
      const headers = {};
      if (envMode === 'production') {
        process.env.AUTH_ENABLED = 'true';
        process.env.KEYCLOAK_JWKS_URI = jwksUri;
        process.env.KEYCLOAK_ISSUER = 'https://idp.medicare-pro.test';
        process.env.KEYCLOAK_AUDIENCE = 'medicare-pro-api';
        headers.Authorization = `Bearer ${validProdBearerToken}`;
      } else {
        process.env.AUTH_ENABLED = 'false';
        delete process.env.KEYCLOAK_JWKS_URI;
      }

      await captureLogs(async ({ warns, errors }) => {
        const getRes = await fetch(`${baseUrl}/api/patients?limit=50`, { headers });
        assert.equal(getRes.status, 503, `GET /api/patients in ${envMode} must return 503`);
        const getRaw = await getRes.text();
        const getJson = JSON.parse(getRaw);

        assert.equal(getJson.success, false);
        assert.equal(getJson.error.code, 'DATABASE_UNAVAILABLE');
        assert.equal(getJson.error.message, dbError.DATABASE_UNAVAILABLE_MESSAGE);
        assert.equal(getJson.error.details, undefined);
        assert.equal(getJson.error.stack, undefined);

        const postRes = await fetch(`${baseUrl}/api/patients`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ fullName: 'Asha Rao', gender: 'female' }),
        });
        assert.equal(postRes.status, 503, `POST /api/patients in ${envMode} must return 503`);
        const postRaw = await postRes.text();
        const postJson = JSON.parse(postRaw);

        assert.equal(postJson.success, false);
        assert.equal(postJson.error.code, 'DATABASE_UNAVAILABLE');
        assert.equal(postJson.error.message, dbError.DATABASE_UNAVAILABLE_MESSAGE);
        assert.equal(postJson.error.details, undefined);
        assert.equal(postJson.error.stack, undefined);

        for (const body of [getRaw, postRaw]) {
          for (const forbidden of ['ECONNREFUSED', '127.0.0.1', ':1', '5432', 'postgres://', 'SELECT', '/app/']) {
            assert.ok(!body.includes(forbidden), `DATABASE_UNAVAILABLE (${envMode}) must not expose "${forbidden}"`);
          }
        }

        // RBAC permission/user lookup may emit a DB-fallback warning when PostgreSQL is offline;
        // verify errorHandler itself logged zero 4xx warnings for the 503 DB outage responses.
        assert.equal(warns.filter((entry) => entry.meta?.statusCode).length, 0);
        assert.equal(errors.length, 2);
        for (const entry of errors) {
          assert.equal(entry.meta.statusCode, 503);
          assert.equal(entry.meta.code, 'DATABASE_UNAVAILABLE');
          assert.equal(typeof entry.meta.stack, 'string', 'server logs must keep stack trace for incident triage');
          assert.ok(entry.meta.causeMessage, 'server logs must preserve underlying DB failure cause');
        }
      });
    }
    process.env.AUTH_ENABLED = 'false';
    delete process.env.KEYCLOAK_JWKS_URI;
  });
});

describe('errorHandler middleware — production 5xx sanitization & 4xx compatibility', () => {
  test('logs expected 4xx AppErrors with logger.warn (no stack) and preserves safe client messages', async () => {
    process.env.NODE_ENV = 'production';
    await captureLogs(async ({ warns, errors }) => {
      for (const [path, expectedStatus, expectedMsg] of [
        ['/err/400', 400, '"fullName" is required.'],
        ['/err/401', 401, 'Authentication required.'],
        ['/err/403', 403, 'Insufficient permissions.'],
        ['/err/missing-route', 404, 'Route not found: GET /err/missing-route'],
      ]) {
        const res = await fetch(`${baseUrl}${path}`);
        assert.equal(res.status, expectedStatus);
        const json = await res.json();
        assert.equal(json.success, false);
        assert.equal(json.error.message, expectedMsg);
        assert.equal(json.error.stack, undefined);
      }

      assert.equal(errors.length, 0, '4xx errors must not be logged via logger.error');
      assert.equal(warns.length, 4);
      for (const entry of warns) {
        assert.equal(entry.meta.stack, undefined);
      }
    });
  });

  test('does not classify arbitrary non-DB upstream ECONNREFUSED as DATABASE_UNAVAILABLE', async () => {
    process.env.NODE_ENV = 'production';
    await captureLogs(async ({ errors }) => {
      const res = await fetch(`${baseUrl}/err/500-raw-upstream-econnrefused`);
      assert.equal(res.status, 500);
      const rawText = await res.text();
      const json = JSON.parse(rawText);

      assert.equal(json.success, false);
      assert.equal(json.error.code, 'INTERNAL_ERROR');
      assert.equal(json.error.message, 'An internal server error occurred.');
      assert.equal(json.error.details, undefined);
      assert.equal(json.error.stack, undefined);
      assert.ok(!rawText.includes('ECONNREFUSED'));
      assert.ok(!rawText.includes('10.0.0.9'));
      assert.equal(errors.length, 1);
      assert.match(errors[0].msg, /ECONNREFUSED/);
      assert.equal(typeof errors[0].meta.stack, 'string');
    });
  });

  test('sanitizes unexpected 500 and AppError.internal in production while retaining server-side log diagnostics', async () => {
    process.env.NODE_ENV = 'production';
    await captureLogs(async ({ warns, errors }) => {
      for (const endpoint of ['/err/500-raw-db', '/err/500-app-internal']) {
        const res = await fetch(`${baseUrl}${endpoint}`);
        assert.equal(res.status, 500);
        const rawText = await res.text();
        const json = JSON.parse(rawText);

        assert.equal(json.success, false);
        assert.equal(json.error.code, 'INTERNAL_ERROR');
        assert.equal(json.error.message, 'An internal server error occurred.');
        assert.equal(json.error.stack, undefined);
        assert.equal(json.error.details, undefined);

        for (const forbidden of [
          'ECONNREFUSED',
          '5432',
          'postgres://',
          'supersecret',
          'topsecret',
          'SELECT',
          '/app/',
          'patients.repository.js',
        ]) {
          assert.ok(
            !rawText.includes(forbidden),
            `production 500 response (${endpoint}) must not expose "${forbidden}"`
          );
        }
      }

      assert.equal(warns.length, 0);
      assert.equal(errors.length, 2);
      for (const entry of errors) {
        assert.equal(entry.meta.statusCode, 500);
        assert.equal(typeof entry.meta.stack, 'string', 'production server logs must keep stack traces');
      }
    });
  });

  test('sanitizes production 502, 503, and 504 AppErrors and maps unapproved uppercase codes to INTERNAL_ERROR', async () => {
    process.env.NODE_ENV = 'production';
    await captureLogs(async ({ errors }) => {
      const cases = [
        {
          path: '/err/502-leaky',
          status: 502,
          code: 'INTERNAL_ERROR', // UPSTREAM_BAD_GATEWAY is NOT in explicit allowlist
          forbidden: ['10.0.0.8', '8001', 'secret123', 'Upstream OCR failed', 'UPSTREAM_BAD_GATEWAY'],
        },
        {
          path: '/err/503-auth-required',
          status: 503,
          code: 'AUTH_REQUIRED', // Explicitly allowlisted
          forbidden: ['Keycloak', 'OIDC', 'AUTH_ENABLED', 'envVar'],
        },
        {
          path: '/err/504-leaky',
          status: 504,
          code: 'INTERNAL_ERROR', // UPSTREAM_TIMEOUT is NOT in explicit allowlist
          forbidden: ['internal.local', '9443', 'key=abc', 'internalUrl', 'UPSTREAM_TIMEOUT'],
        },
      ];

      for (const c of cases) {
        const res = await fetch(`${baseUrl}${c.path}`);
        assert.equal(res.status, c.status);
        const rawText = await res.text();
        const json = JSON.parse(rawText);

        assert.equal(json.success, false);
        assert.equal(json.error.code, c.code);
        assert.equal(json.error.details, undefined);
        assert.equal(json.error.stack, undefined);
        assert.ok(typeof json.error.message === 'string' && json.error.message.length > 0);

        for (const token of c.forbidden) {
          assert.ok(!rawText.includes(token), `production ${c.status} must not leak "${token}"`);
        }
      }

      assert.equal(errors.length, 3);
      for (const entry of errors) {
        assert.equal(typeof entry.meta.stack, 'string', '5xx server logs must preserve stack');
      }
    });
  });

  test('normalizes PostgreSQL 23505, 23503, 22P02 and Multer errors safely in production', async () => {
    process.env.NODE_ENV = 'production';
    await captureLogs(async () => {
      const r1 = await fetch(`${baseUrl}/err/pg-23505`);
      assert.equal(r1.status, 409);
      const j1 = await r1.json();
      assert.equal(j1.error.code, 'CONFLICT');
      assert.equal(j1.error.message, 'Duplicate record detected');
      assert.equal(j1.error.details ?? null, null);

      const r2 = await fetch(`${baseUrl}/err/pg-23503`);
      assert.equal(r2.status, 400);
      const j2 = await r2.json();
      assert.equal(j2.error.message, 'Referenced record does not exist');
      assert.equal(j2.error.details ?? null, null);

      const r3 = await fetch(`${baseUrl}/err/pg-22P02`);
      assert.equal(r3.status, 400);
      const j3 = await r3.json();
      assert.equal(j3.error.message, 'Invalid identifier format supplied');

      const r4 = await fetch(`${baseUrl}/err/multer-size`);
      assert.equal(r4.status, 413);
      const j4 = await r4.json();
      assert.equal(j4.error.code, 'PAYLOAD_TOO_LARGE');

      const r5 = await fetch(`${baseUrl}/err/multer-field`);
      assert.equal(r5.status, 400);
      const j5 = await r5.json();
      assert.equal(j5.error.code, 'BAD_REQUEST');
    });
  });
});

describe('errorHandler middleware — development error behavior', () => {
  test('preserves raw error message and stack trace on non-DB 500 in development and logs stack via logger.error', async () => {
    process.env.NODE_ENV = 'development';
    await captureLogs(async ({ warns, errors }) => {
      const res = await fetch(`${baseUrl}/err/500-raw-db`);
      assert.equal(res.status, 500);
      const json = await res.json();

      assert.equal(json.success, false);
      assert.equal(json.error.code, 'INTERNAL_ERROR');
      assert.match(json.error.message, /ECONNREFUSED/);
      assert.equal(typeof json.error.stack, 'string');
      assert.ok(json.error.stack.length > 0);

      assert.equal(warns.length, 0);
      assert.equal(errors.length, 1);
      assert.equal(typeof errors[0].meta.stack, 'string');
    });
  });

  test('retains PostgreSQL constraint details on 23505 in development', async () => {
    process.env.NODE_ENV = 'development';
    await captureLogs(async () => {
      const res = await fetch(`${baseUrl}/err/pg-23505`);
      assert.equal(res.status, 409);
      const json = await res.json();
      assert.equal(json.error.details?.constraint, 'patients_mrn_key');
    });
  });
});
