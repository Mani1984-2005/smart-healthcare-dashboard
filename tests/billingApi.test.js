// tests/billingApi.test.js
// Contract tests for the shared billing API client.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setAccessToken } from '../src/api/client.js';
import {
  fetchInvoices,
  fetchBillingSummary,
  createInvoice,
  fetchInvoiceById,
  updateInvoiceStatus,
} from '../src/api/billingApi.js';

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

describe('Billing API client contract (C2)', () => {
  test('uses /api/billing/invoices and /api/billing/summary with auth header and normalized filters', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('/api/billing/summary')) {
        return jsonResponse({ success: true, data: { collected: 10, outstanding: 5 } });
      }
      return jsonResponse({ success: true, data: [{ id: 'inv-1' }], pagination: { total: 1 } });
    };
    try {
      setAccessToken('billing-token');
      const invoices = await fetchInvoices({ status: 'All', payer: 'All payers', query: '', patientId: 'p1' });
      assert.deepEqual(invoices, [{ id: 'inv-1' }]);
      assert.equal(calls[0].url, '/api/billing/invoices?patientId=p1');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer billing-token');

      const summary = await fetchBillingSummary();
      assert.equal(summary.outstanding, 5);
      assert.equal(calls[1].url, '/api/billing/summary');
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('create/read/status operations target documented billing endpoints', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ success: true, data: { id: 'inv-9', status: 'pending' } }, options.method === 'POST' ? 201 : 200);
    };
    try {
      await createInvoice({ patientId: 'p1', lineItems: [] });
      await fetchInvoiceById('inv-9');
      await updateInvoiceStatus('inv-9', { status: 'paid' });
      assert.deepEqual(calls.map((c) => [c.options.method, c.url]), [
        ['POST', '/api/billing/invoices'],
        ['GET', '/api/billing/inv-9'],
        ['PATCH', '/api/billing/inv-9/status'],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('surfaces standard backend error envelope as Error with status and code', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => jsonResponse(
      { success: false, error: { code: 'FORBIDDEN', message: 'Missing permission' } },
      403
    );
    try {
      await assert.rejects(
        () => fetchBillingSummary(),
        (err) => err.status === 403 && err.code === 'FORBIDDEN' && /Missing permission/.test(err.message)
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
