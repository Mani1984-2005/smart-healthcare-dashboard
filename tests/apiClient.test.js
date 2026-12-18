// tests/apiClient.test.js
// Targeted verification test for apiClient.patch, request serialization, patient payload builder, and live backend proxy
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { apiClient } from '../src/api/client.js';
import { buildPatientPayload, fetchPatients } from '../src/api/patients.js';

describe('apiClient Suite', () => {
  let calls = [];

  beforeEach(() => {
    calls = [];
  });

  test('apiClient exposes all standard HTTP methods including patch', () => {
    assert.equal(typeof apiClient.get, 'function', 'apiClient.get must be a function');
    assert.equal(typeof apiClient.post, 'function', 'apiClient.post must be a function');
    assert.equal(typeof apiClient.patch, 'function', 'apiClient.patch must be a function');
    assert.equal(typeof apiClient.delete, 'function', 'apiClient.delete must be a function');
  });

  test('apiClient.patch sends PATCH method, application/json header, and serialized body', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({ success: true, data: { id: 'uuid-1', fullName: 'Jane Doe' } }),
      };
    };

    try {
      const payload = { fullName: 'Jane Doe', gender: 'female' };
      const res = await apiClient.patch('/patients/uuid-1', payload);

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/api/patients/uuid-1');
      assert.equal(calls[0].options.method, 'PATCH');
      assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
      assert.equal(calls[0].options.headers['Accept'], 'application/json');
      assert.equal(calls[0].options.body, JSON.stringify(payload));
      assert.deepEqual(res, { data: { success: true, data: { id: 'uuid-1', fullName: 'Jane Doe' } } });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('apiClient.get and fetchPatients forward AbortSignal and auth headers to actual fetch()', async () => {
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();

    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({ success: true, data: [] }),
      };
    };

    try {
      const data = await fetchPatients(
        { limit: 50 },
        { signal: controller.signal, headers: { Authorization: 'Bearer test-token' } }
      );

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/api/patients?limit=50');
      assert.equal(calls[0].options.method, 'GET');
      assert.equal(calls[0].options.signal, controller.signal);
      assert.equal(calls[0].options.headers['Accept'], 'application/json');
      assert.equal(calls[0].options.headers['Authorization'], 'Bearer test-token');
      assert.deepEqual(data, { success: true, data: [] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('existing callers without signal continue working identically', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({ success: true, data: [{ id: 'p-1' }] }),
      };
    };

    try {
      const data = await fetchPatients({ limit: 20 });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/api/patients?limit=20');
      assert.equal('signal' in calls[0].options, false);
      assert.deepEqual(data, { success: true, data: [{ id: 'p-1' }] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('aborting the controller cancels the underlying fetch request and propagates AbortError', async () => {
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();
    let seenSignal = null;

    globalThis.fetch = (_url, options) => {
      seenSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          },
          { once: true }
        );
      });
    };

    try {
      const pending = fetchPatients({ limit: 50 }, { signal: controller.signal });
      assert.equal(seenSignal, controller.signal);
      controller.abort();

      await assert.rejects(
        () => pending,
        (err) => err?.name === 'AbortError'
      );
      assert.equal(seenSignal.aborted, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('apiClient throws an Error on non-2xx response with server error message and code', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({ error: { code: 'BAD_REQUEST', message: '"fullName" is required.' } }),
    });

    try {
      await assert.rejects(
        async () => {
          await apiClient.post('/patients', {});
        },
        (err) => {
          assert.equal(err.message, '"fullName" is required.');
          assert.equal(err.status, 400);
          assert.equal(err.code, 'BAD_REQUEST');
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('apiClient safely handles non-JSON / HTML error responses', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      headers: { get: () => 'text/html' },
      text: async () => '<html><body>502 Bad Gateway</body></html>',
    });

    try {
      await assert.rejects(
        async () => {
          await apiClient.get('/patients');
        },
        (err) => {
          assert.match(err.message, /502 Bad Gateway/);
          assert.equal(err.status, 502);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('buildPatientPayload Suite', () => {
  test('transforms UI form into backend-compatible schema', () => {
    const raw = {
      name: 'Ravi Kumar',
      gender: 'Male',
      phone: '9876543210',
      bloodGroup: 'O+',
      allergies: 'Penicillin, Aspirin',
      disease: 'Fever, Diabetes',
      address: 'Davangere',
      emergencyContact: '9123456789',
    };

    const payload = buildPatientPayload(raw);

    assert.equal(payload.fullName, 'Ravi Kumar');
    assert.equal(payload.gender, 'male');
    assert.equal(payload.bloodType, 'O+');
    assert.deepEqual(payload.knownAllergies, ['Penicillin', 'Aspirin']);
    assert.deepEqual(payload.chronicConditions, ['Fever', 'Diabetes']);
    assert.equal(payload.emergencyContactPhone, '9123456789');
  });

  test('normalizes unrecognized gender to unspecified', () => {
    const payload = buildPatientPayload({ name: 'Alex', gender: 'Unknown' });
    assert.equal(payload.gender, 'unspecified');
  });

  test('handles empty allergies and conditions gracefully as empty arrays', () => {
    const payload = buildPatientPayload({ name: 'Sam' });
    assert.deepEqual(payload.knownAllergies, []);
    assert.deepEqual(payload.chronicConditions, []);
  });
});

describe('Live Backend & Proxy Connectivity Suite', () => {
  let backendServer;
  let proxyServer;
  let backendBaseUrl;
  let proxyBaseUrl;
  let dbPool;
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    DB_MODE: process.env.DB_MODE,
    PGLITE_DATA_DIR: process.env.PGLITE_DATA_DIR,
    AUTH_ENABLED: process.env.AUTH_ENABLED,
  };

  before(async () => {
    // Isolate test backend from production medicare_pro database.
    process.env.NODE_ENV = 'test';
    process.env.DB_MODE = 'pglite';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.AUTH_ENABLED = 'false';

    const rootDir = process.cwd();
    const toUrl = (rel) => pathToFileURL(path.join(rootDir, rel)).href;
    const expressMod = await import(toUrl('backend/node_modules/express/index.js'));
    const express = expressMod.default;
    const healthRoutes = (await import(toUrl('backend/src/routes/health.routes.js'))).default;
    const patientsRoutes = (await import(toUrl('backend/src/routes/patients.routes.js'))).default;
    const { errorHandler } = await import(toUrl('backend/src/middleware/errorHandler.js'));
    dbPool = (await import(toUrl('backend/src/config/db.js'))).default;

    const app = express();
    app.use(express.json());
    app.use('/api/health', healthRoutes);
    app.use('/api/patients', patientsRoutes);
    app.use(errorHandler);

    backendServer = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const backendPort = backendServer.address().port;
    backendBaseUrl = `http://127.0.0.1:${backendPort}`;

    // Ephemeral HTTP proxy mirroring Vite's /api -> backend proxy
    proxyServer = http.createServer((req, res) => {
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        }
      );
      proxyReq.on('error', () => {
        res.writeHead(502);
        res.end('Bad Gateway');
      });
      req.pipe(proxyReq, { end: true });
    });
    await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    proxyBaseUrl = `http://127.0.0.1:${proxyServer.address().port}`;
  });

  after(async () => {
    if (proxyServer) await new Promise((r) => proxyServer.close(r));
    if (backendServer) await new Promise((r) => backendServer.close(r));
    if (dbPool) await dbPool.end().catch(() => {});
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test('GET /api/health responds with service metadata and accurate database status', async () => {
    const res = await fetch(`${backendBaseUrl}/api/health`);
    assert.equal(res.status, 200, 'Health endpoint should return HTTP 200');
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.service, 'medicare-pro-backend');
    assert.equal(json.status, 'ok');
    assert.ok(
      json.database === 'connected' || json.database === 'disconnected',
      'Database should report connected or disconnected'
    );
  });

  test('GET /api/health reaches backend via dev proxy', async () => {
    const res = await fetch(`${proxyBaseUrl}/api/health`);
    assert.equal(res.status, 200, 'Proxied health endpoint should return HTTP 200');
    const json = await res.json();
    assert.equal(json.service, 'medicare-pro-backend');
    assert.ok(json.database === 'connected' || json.database === 'disconnected');
  });

  test('POST /api/patients validates payload and returns 400 Bad Request on missing fields', async () => {
    const res = await fetch(`${proxyBaseUrl}/api/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400, 'Missing fullName should trigger HTTP 400 Bad Request');
    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.error.code, 'BAD_REQUEST');
    assert.match(json.error.message, /fullName/);
  });

  test('GET /api/patients succeeds when DB is connected or returns sanitized 503 when disconnected', async () => {
    const healthRes = await fetch(`${proxyBaseUrl}/api/health`);
    const health = await healthRes.json();

    const getRes = await fetch(`${proxyBaseUrl}/api/patients?limit=50`);
    const getRaw = await getRes.text();
    const getJson = JSON.parse(getRaw);

    if (health.database === 'connected') {
      assert.equal(getRes.status, 200, 'GET /api/patients should return HTTP 200 when DB is connected');
      assert.equal(getJson.success, true);
      assert.ok(Array.isArray(getJson.data));
    } else {
      assert.equal(getRes.status, 503, 'GET /api/patients should return HTTP 503 when DB is unavailable');
      assert.equal(getJson.success, false);
      assert.equal(getJson.error.code, 'DATABASE_UNAVAILABLE');
      assert.equal(getJson.error.stack, undefined);
      assert.ok(!/ECONNREFUSED|5432|127\.0\.0\.1|postgres:\/\//i.test(getRaw));
    }
  });
});
