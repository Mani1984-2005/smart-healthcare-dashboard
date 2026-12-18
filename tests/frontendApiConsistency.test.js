// tests/frontendApiConsistency.test.js
// Contract tests for M7 frontend API consistency fixes.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setAccessToken } from '../src/api/client.js';
import api from '../src/services/api.js';
import { uploadPrescription } from '../src/api/prescriptions.js';
import {
  searchMedicineCatalogueApi,
  rematchPrescriptionMedicines,
} from '../src/api/pharmacyOcr.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('Frontend API consistency (M7)', () => {
  test('legacy src/services/api.js wrapper delegates to shared apiClient', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ success: true, data: { ok: true } });
    };
    try {
      setAccessToken('legacy-token');
      const getRes = await api.get('/patients', { page: 2, limit: 10 });
      assert.equal(getRes.data.data.ok, true);
      assert.equal(calls[0].url, '/api/patients?page=2&limit=10');
      assert.equal(calls[0].options.method, 'GET');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer legacy-token');

      await api.post('/patients', { fullName: 'Test' });
      assert.equal(calls[1].url, '/api/patients');
      assert.equal(calls[1].options.method, 'POST');
      assert.equal(calls[1].options.body, JSON.stringify({ fullName: 'Test' }));
      assert.equal(calls[1].options.headers['Content-Type'], 'application/json');

      await api.put('/patients/1', { fullName: 'Updated' });
      await api.patch('/patients/1', { isActive: false });
      await api.delete('/patients/1');
      assert.deepEqual(
        calls.slice(2).map((c) => [c.options.method, c.url]),
        [
          ['PUT', '/api/patients/1'],
          ['PATCH', '/api/patients/1'],
          ['DELETE', '/api/patients/1'],
        ]
      );
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('prescription upload lets the runtime set multipart Content-Type', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ success: true, data: { id: 'rx-upload-1' } }, 201);
    };
    try {
      const file = new Blob(['fake-image-bytes'], { type: 'image/png' });
      const result = await uploadPrescription(file, 'camera');
      assert.deepEqual(result, { id: 'rx-upload-1' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/api/prescriptions/upload');
      assert.equal(calls[0].options.method, 'POST');
      assert.ok(calls[0].options.body instanceof FormData);
      const headerNames = Object.keys(calls[0].options.headers).map((h) => h.toLowerCase());
      assert.ok(!headerNames.includes('content-type'), 'multipart Content-Type must not be set manually');
      assert.ok(!('onUploadProgress' in calls[0].options));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('pharmacy OCR catalogue and match helpers unwrap the standard data envelope', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.includes('/catalogue')) {
        return jsonResponse({ success: true, data: [{ medicineKey: 'aspirin' }] });
      }
      return jsonResponse({ success: true, data: { matched: 2 } });
    };
    try {
      const catalogue = await searchMedicineCatalogueApi({ q: 'aspirin', category: 'analgesic', limit: 10 });
      assert.deepEqual(catalogue, [{ medicineKey: 'aspirin' }]);
      assert.equal(
        calls[0].url,
        '/api/prescription-uploads/catalogue?q=aspirin&category=analgesic&limit=10'
      );

      const matched = await rematchPrescriptionMedicines('upload-1', {
        medicines: [{ medicineKey: 'aspirin' }],
        extraCatalogue: [],
      });
      assert.deepEqual(matched, { matched: 2 });
      assert.equal(calls[1].url, '/api/prescription-uploads/upload-1/match');
      assert.equal(calls[1].options.method, 'POST');
      assert.deepEqual(JSON.parse(calls[1].options.body), {
        medicines: [{ medicineKey: 'aspirin' }],
        extraCatalogue: [],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
