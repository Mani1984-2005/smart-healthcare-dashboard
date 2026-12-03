// tests/patientsPageAndChart.test.js
// Focused tests for:
//  - PatientsPage direct API loading, 7 distinct states, AbortController timeout & unmount cancellation,
//    no /api/health gate, no fake/localStorage fallback, and UI error sanitization
//  - DashboardPage InlineAreaChart duplicate-key fix and unchanged coordinate calculations

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchPatients } from '../src/api/patients.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const patientsPageSource = fs.readFileSync(path.join(ROOT, 'src/pages/PatientsPage.jsx'), 'utf8');
const dashboardPageSource = fs.readFileSync(path.join(ROOT, 'src/pages/DashboardPage.jsx'), 'utf8');

// Dynamically import the exact pure helper module embedded in src/pages/PatientsPage.jsx
// so tests exercise the real production implementation directly without JSX transpilation.
async function loadPatientsHelpers() {
  const startMarker = '/* PATIENTS_LOADER_HELPERS_START */';
  const endMarker = '/* PATIENTS_LOADER_HELPERS_END */';
  const startIdx = patientsPageSource.indexOf(startMarker);
  const endIdx = patientsPageSource.indexOf(endMarker);
  assert.ok(startIdx !== -1 && endIdx !== -1, 'PatientsPage helper markers must exist');
  const code = patientsPageSource.slice(startIdx + startMarker.length, endIdx);
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

const helpers = await loadPatientsHelpers();

describe('PatientsPage — real HTTP cancellation chain (executePatientsLoad -> fetchPatients -> apiClient.get -> fetch)', () => {
  test('forwards AbortSignal to the actual fetch() call and loads mapped patients on success', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = null;
    let capturedSignal = null;

    globalThis.fetch = async (url, options) => {
      capturedUrl = url;
      capturedSignal = options?.signal;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({
          success: true,
          data: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              mrn: 'MRN-000001',
              fullName: 'Asha Rao',
              gender: 'female',
              phone: '9876543210',
              chronicConditions: ['Diabetes', 'Hypertension'],
              knownAllergies: ['Penicillin'],
              bloodType: 'O+',
              emergencyContactPhone: '9000000001',
              isActive: true,
              createdAt: '2026-11-20T10:00:00.000Z',
            },
          ],
        }),
      };
    };

    try {
      const outcome = await helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
      });

      assert.equal(capturedUrl, '/api/patients?limit=50');
      assert.ok(capturedSignal instanceof AbortSignal, 'actual fetch() must receive an AbortSignal');
      assert.equal(capturedSignal.aborted, false);
      assert.equal(outcome.status, 'success');
      assert.equal(outcome.patients.length, 1);
      assert.equal(outcome.patients[0].name, 'Asha Rao');
      assert.equal(outcome.patients[0].gender, 'Female');
      assert.equal(outcome.patients[0].disease, 'Diabetes, Hypertension');
      assert.equal(outcome.patients[0].allergies, 'Penicillin');
      assert.equal(outcome.patients[0].status, 'Active');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('timeout aborts the real fetch() request and returns api_unavailable without unhandled rejections', async () => {
    const originalFetch = globalThis.fetch;
    let capturedSignal = null;
    let fetchAborted = false;
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);

    globalThis.fetch = (_url, options) => {
      capturedSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            fetchAborted = true;
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          },
          { once: true }
        );
      });
    };

    try {
      const outcome = await helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
        timeoutMs: 25,
      });

      assert.equal(outcome.status, 'api_unavailable');
      assert.deepEqual(outcome.patients, []);
      assert.ok(capturedSignal instanceof AbortSignal);
      assert.equal(capturedSignal.aborted, true, 'timeout must abort the real fetch signal');
      assert.equal(fetchAborted, true, 'real fetch() abort listener must fire on timeout');

      await new Promise((r) => setTimeout(r, 15));
      assert.equal(unhandled, 0, 'timeout abort must not trigger unhandledRejection');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      globalThis.fetch = originalFetch;
    }
  });

  test('unmount cancellation aborts the real fetch() request and returns cancelled (not api_unavailable)', async () => {
    const originalFetch = globalThis.fetch;
    const unmountController = new AbortController();
    let capturedSignal = null;
    let fetchAborted = false;
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);

    globalThis.fetch = (_url, options) => {
      capturedSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            fetchAborted = true;
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          },
          { once: true }
        );
      });
    };

    try {
      const loadPromise = helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
        timeoutMs: 5000,
        signal: unmountController.signal,
      });

      await new Promise((r) => setTimeout(r, 10));
      unmountController.abort();

      const outcome = await loadPromise;
      assert.equal(outcome.status, 'cancelled');
      assert.ok(capturedSignal instanceof AbortSignal);
      assert.equal(capturedSignal.aborted, true, 'unmount must abort the real fetch signal');
      assert.equal(fetchAborted, true, 'real fetch() abort listener must fire on unmount');

      await new Promise((r) => setTimeout(r, 15));
      assert.equal(unhandled, 0, 'unmount cancellation must not produce an unhandledRejection');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      globalThis.fetch = originalFetch;
    }
  });

  test('retry cancellation aborts the first in-flight real fetch() and delivers the newer retry response', async () => {
    const originalFetch = globalThis.fetch;
    const signals = [];
    let firstAborted = false;
    let callCount = 0;

    globalThis.fetch = (_url, options) => {
      callCount += 1;
      signals.push(options?.signal);
      if (callCount === 1) {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => {
              firstAborted = true;
              const abortErr = new Error('The operation was aborted.');
              abortErr.name = 'AbortError';
              reject(abortErr);
            },
            { once: true }
          );
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({
          success: true,
          data: [{ id: '22222222-2222-4222-8222-222222222222', fullName: 'Vikram Patel', gender: 'male', isActive: true }],
        }),
      });
    };

    try {
      const firstController = new AbortController();
      const secondController = new AbortController();

      const firstLoad = helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
        signal: firstController.signal,
      });

      await new Promise((r) => setTimeout(r, 10));
      // Simulate Retry triggering effect cleanup on the previous request before starting a fresh load
      firstController.abort();
      const secondLoad = helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
        signal: secondController.signal,
      });

      const [firstOutcome, secondOutcome] = await Promise.all([firstLoad, secondLoad]);
      assert.equal(firstAborted, true, 'first real fetch() must be aborted on retry');
      assert.equal(signals[0].aborted, true);
      assert.equal(signals[1].aborted, false);
      assert.equal(firstOutcome.status, 'cancelled');
      assert.equal(secondOutcome.status, 'success');
      assert.equal(secondOutcome.patients[0].name, 'Vikram Patel');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('production 503 DATABASE_UNAVAILABLE response from fetchPatients classifies as db_unavailable', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 503,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({
        success: false,
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'The database service is temporarily unavailable.',
        },
      }),
    });

    try {
      const outcome = await helpers.executePatientsLoad({
        fetcher: fetchPatients,
        params: { limit: 50 },
      });

      assert.equal(outcome.status, 'db_unavailable');
      assert.deepEqual(outcome.patients, []);
      const copy = helpers.PATIENT_LOAD_STATE_COPY.db_unavailable;
      assert.equal(copy.badge, 'Database Unavailable');
      assert.ok(!/5432|ECONNREFUSED|SELECT|postgres:\/\//i.test(copy.description));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('PatientsPage — API loading states and error classification', () => {
  test('returns distinct empty state when database returns zero patients', async () => {
    const outcome = await helpers.executePatientsLoad({
      fetcher: async () => ({ success: true, data: [] }),
    });

    assert.equal(outcome.status, 'empty');
    assert.deepEqual(outcome.patients, []);
  });

  test('classifies network failure and non-DB 502/503/504 errors as api_unavailable with empty list', async () => {
    const networkOutcome = await helpers.executePatientsLoad({
      fetcher: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    assert.equal(networkOutcome.status, 'api_unavailable');
    assert.deepEqual(networkOutcome.patients, []);

    for (const status of [502, 503, 504]) {
      const gatewayOutcome = await helpers.executePatientsLoad({
        fetcher: async () => {
          const err = new Error(`HTTP ${status}`);
          err.status = status;
          err.data = { error: { code: 'SERVICE_UNAVAILABLE', message: 'Upstream unavailable' } };
          throw err;
        },
      });
      assert.equal(gatewayOutcome.status, 'api_unavailable');
      assert.deepEqual(gatewayOutcome.patients, []);
    }
  });

  test('classifies 401 as auth_required and 403 as forbidden with empty patient list', async () => {
    const unauth = await helpers.executePatientsLoad({
      fetcher: async () => {
        const err = new Error('Authentication required');
        err.status = 401;
        throw err;
      },
    });
    assert.equal(unauth.status, 'auth_required');
    assert.deepEqual(unauth.patients, []);

    const forbidden = await helpers.executePatientsLoad({
      fetcher: async () => {
        const err = new Error('Forbidden');
        err.status = 403;
        throw err;
      },
    });
    assert.equal(forbidden.status, 'forbidden');
    assert.deepEqual(forbidden.patients, []);
    assert.equal(helpers.PATIENT_LOAD_STATE_COPY.forbidden.canRetry, false);
  });

  test('keeps generic 500, arbitrary upstream ECONNREFUSED 500, and malformed responses as api_error', async () => {
    const prod500 = await helpers.executePatientsLoad({
      fetcher: async () => {
        const err = new Error('An internal server error occurred.');
        err.status = 500;
        err.data = { error: { code: 'INTERNAL_ERROR', message: 'An internal server error occurred.' } };
        throw err;
      },
    });
    assert.equal(prod500.status, 'api_error');
    assert.deepEqual(prod500.patients, []);

    const upstream500 = await helpers.executePatientsLoad({
      fetcher: async () => {
        const err = new Error('connect ECONNREFUSED 10.0.0.5:8001');
        err.status = 500;
        err.data = { error: { code: 'INTERNAL_ERROR', message: 'connect ECONNREFUSED 10.0.0.5:8001' } };
        throw err;
      },
    });
    assert.equal(upstream500.status, 'api_error');
    assert.deepEqual(upstream500.patients, []);

    const malformed = await helpers.executePatientsLoad({
      fetcher: async () => ({ success: true, data: null }),
    });
    assert.equal(malformed.status, 'api_error');
    assert.deepEqual(malformed.patients, []);
  });

  test('pre-aborted signal returns cancelled immediately without invoking fetcher', async () => {
    const controller = new AbortController();
    controller.abort();
    let invoked = false;
    const preAborted = await helpers.executePatientsLoad({
      signal: controller.signal,
      fetcher: async () => {
        invoked = true;
        return { success: true, data: [] };
      },
    });
    assert.equal(preAborted.status, 'cancelled');
    assert.equal(invoked, false);
  });

  test('formatSafeSaveError handles DATABASE_UNAVAILABLE, strips SQL/paths/credentials, and preserves safe 400 validation errors', () => {
    const valid400 = Object.assign(new Error('"fullName" is required.'), { status: 400 });
    assert.match(helpers.formatSafeSaveError(valid400), /"fullName" is required\./);

    const leaky400 = Object.assign(
      new Error('SELECT * FROM patients WHERE password=secret at /app/src/db.js'),
      { status: 400 }
    );
    const safe400 = helpers.formatSafeSaveError(leaky400);
    assert.ok(!/SELECT|password|\/app\//i.test(safe400));

    const db503 = Object.assign(new Error('The database service is temporarily unavailable.'), {
      status: 503,
      code: 'DATABASE_UNAVAILABLE',
      data: { error: { code: 'DATABASE_UNAVAILABLE', message: 'The database service is temporarily unavailable.' } },
    });
    const safeDb = helpers.formatSafeSaveError(db503);
    assert.match(safeDb, /database is currently unavailable/i);
    assert.ok(!/5432|ECONNREFUSED|127\.0\.0\.1/.test(safeDb));
  });
});

describe('PatientsPage — architectural invariants', () => {
  test('removes /api/health preflight gate, mock initialPatients, and localStorage fallback', () => {
    assert.ok(!patientsPageSource.includes('/health'), 'must not preflight-gate on /api/health');
    assert.ok(!patientsPageSource.includes('initialPatients'), 'must not retain hardcoded mock patients');
    assert.ok(!patientsPageSource.includes('localStorage'), 'must not fall back to localStorage');
    assert.match(patientsPageSource, /fetcher:\s*fetchPatients/);
    assert.match(patientsPageSource, /params:\s*\{\s*limit:\s*50\s*\}/);
    assert.match(patientsPageSource, /new AbortController\(\)/);
    assert.match(patientsPageSource, /controller\.abort\(\)/);
  });

  test('preserves CRUD, search/filters, profile modal, and PDF export', () => {
    assert.match(patientsPageSource, /createPatient/);
    assert.match(patientsPageSource, /updatePatient/);
    assert.match(patientsPageSource, /generatePatientPDF/);
    assert.match(patientsPageSource, /SearchInput/);
    assert.match(patientsPageSource, /DataTable/);
    assert.match(patientsPageSource, /Patient Profile/);
  });
});

describe('DashboardPage — InlineAreaChart key uniqueness and calculations', () => {
  function computeChartOutput(data, height = 80) {
    const values = data.map((d) => d.value);
    const labels = data.map((d) => d.label);
    const maxVal = Math.max(...values, 1);
    const w = 500;
    const h = height;
    const padT = 4;
    const padB = 4;
    const xScale = (i) => (i / (data.length - 1)) * (w - 40) + 20;
    const yScale = (v) => h - padB - (v / maxVal) * (h - padT - padB);
    const ticks = [...new Set([0, Math.round(maxVal / 2), maxVal])];
    const gridKeys = ticks.map((v, i) => `grid-${i}-${v}`);
    const labelKeys = labels.map((l, i) => `${l}-${i}`);
    const points = values.map((v, i) => ({ x: xScale(i), y: yScale(v) }));
    return { maxVal, ticks, gridKeys, labelKeys, points };
  }

  test('DashboardPage.jsx contains the deduplicated gridline and label key expressions', () => {
    assert.match(
      dashboardPageSource,
      /\[\.\.\.new Set\(\[0, Math\.round\(maxVal \/ 2\), maxVal\]\)\]\.map\(\(v, i\) =>/
    );
    assert.match(dashboardPageSource, /key=\{`grid-\$\{i\}-\$\{v\}`\}/);
    assert.match(dashboardPageSource, /labels\.map\(\(l, i\) => <span key=\{`\$\{l\}-\$\{i\}`\}/);
  });

  test('generates unique gridline and label keys for maxVal=1, zeros, fractional, equal, and duplicate labels', () => {
    const scenarios = [
      [{ label: 'Mon', value: 0 }, { label: 'Tue', value: 1 }, { label: 'Wed', value: 0 }],
      [{ label: 'Mon', value: 0 }, { label: 'Tue', value: 0 }, { label: 'Wed', value: 0 }],
      [{ label: 'Mon', value: 0.2 }, { label: 'Tue', value: 0.4 }, { label: 'Wed', value: 0.8 }],
      [{ label: 'Mon', value: 0.5 }, { label: 'Tue', value: 1.4 }, { label: 'Wed', value: 0.2 }],
      [{ label: 'Mon', value: 5 }, { label: 'Tue', value: 5 }, { label: 'Wed', value: 5 }],
      [{ label: 'Mon', value: 2 }, { label: 'Mon', value: 4 }, { label: 'Tue', value: 6 }],
    ];

    for (const series of scenarios) {
      const out = computeChartOutput(series);
      assert.equal(new Set(out.gridKeys).size, out.gridKeys.length, 'gridline keys must be unique');
      assert.equal(new Set(out.labelKeys).size, out.labelKeys.length, 'label keys must be unique');
      for (const pt of out.points) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), 'chart coordinates must be finite');
      }
    }

    // Verify exact tick deduplication when maxVal === 1
    const maxOne = computeChartOutput([
      { label: 'Mon', value: 0 },
      { label: 'Tue', value: 1 },
    ]);
    assert.equal(maxOne.maxVal, 1);
    assert.deepEqual(maxOne.ticks, [0, 1]);
    assert.deepEqual(maxOne.gridKeys, ['grid-0-0', 'grid-1-1']);
    assert.equal(maxOne.points[0].y, 76);
    assert.equal(maxOne.points[1].y, 4);
  });
});
