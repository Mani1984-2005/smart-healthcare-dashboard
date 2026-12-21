import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { setAccessToken } from '../src/api/client.js';
import { fetchDoctors, fetchSpecialties } from '../src/api/doctors.js';
import {
  fetchAppointments,
  bookAppointment,
  cancelAppointment,
  rescheduleAppointment,
} from '../src/api/appointments.js';
import {
  fetchPatientLabReports,
  fetchLabReportById,
  createLabReport,
} from '../src/api/labReports.js';
import { fetchAnalyticsDashboard } from '../src/api/analytics.js';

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

describe('Mission 8B Frontend API Integration Contracts', () => {
  test('doctors API fetches /api/doctors and /api/doctors/specialties with auth token', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('/api/doctors/specialties')) {
        return jsonResponse({ success: true, data: ['Cardiology', 'Neurology'] });
      }
      return jsonResponse({
        success: true,
        data: [{ id: 'doc-1', name: 'Dr. Rao', specialty: 'Cardiology' }],
      });
    };

    try {
      setAccessToken('m8b-token');
      const docs = await fetchDoctors({ specialty: 'Cardiology', name: 'Rao' });
      assert.equal(docs.length, 1);
      assert.equal(docs[0].name, 'Dr. Rao');
      assert.equal(calls[0].url, '/api/doctors?specialty=Cardiology&name=Rao');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer m8b-token');

      const specs = await fetchSpecialties();
      assert.deepEqual(specs, ['Cardiology', 'Neurology']);
      assert.equal(calls[1].url, '/api/doctors/specialties');
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('appointments API uses documented GET, POST, PATCH reschedule, DELETE endpoints', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ success: true, data: [{ id: 'apt-1' }] });
    };

    try {
      setAccessToken('m8b-token');
      await fetchAppointments({ patientId: 'pat-1' });
      assert.equal(calls[0].url, '/api/appointments?patientId=pat-1');

      await bookAppointment({
        patientId: 'pat-1',
        doctorId: 'doc-1',
        date: '2026-12-25',
        time: '10:00',
        reason: 'Follow-up',
      });
      assert.equal(calls[1].url, '/api/appointments');
      assert.equal(calls[1].options.method, 'POST');

      await rescheduleAppointment('apt-1', { date: '2026-12-26', time: '11:00' });
      assert.equal(calls[2].url, '/api/appointments/apt-1/reschedule');
      assert.equal(calls[2].options.method, 'PATCH');

      await cancelAppointment('apt-1');
      assert.equal(calls[3].url, '/api/appointments/apt-1');
      assert.equal(calls[3].options.method, 'DELETE');
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('labReports API enforces patient scoping and propagates 403 tenant/RBAC denials', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (url.includes('forbidden-pat')) {
        return jsonResponse({ success: false, error: { message: 'Cross-tenant denied' } }, 403);
      }
      if (url.startsWith('/api/lab-reports/rep-1')) {
        return jsonResponse({
          success: true,
          data: { id: 'rep-1', test_name: 'HbA1c' },
          safetyFlags: [{ message: 'High glucose' }],
        });
      }
      return jsonResponse({ success: true, data: [{ id: 'rep-1', test_name: 'HbA1c' }] });
    };

    try {
      setAccessToken('m8b-token');
      assert.deepEqual(await fetchPatientLabReports(''), []);
      assert.equal(calls.length, 0);

      const list = await fetchPatientLabReports('pat-123');
      assert.equal(list.length, 1);
      assert.equal(calls[0].url, '/api/patients/pat-123/lab-reports');

      await createLabReport({ patientId: 'pat-123', testName: 'HbA1c', resultValue: '7.1' });
      assert.equal(calls[1].url, '/api/lab-reports');
      assert.equal(calls[1].options.method, 'POST');

      const detail = await fetchLabReportById('rep-1');
      assert.equal(detail.safetyFlags.length, 1);

      await assert.rejects(
        () => fetchPatientLabReports('forbidden-pat'),
        (err) => err.status === 403
      );
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('analytics API fetches /api/analytics/dashboard and handles 401 unauthorized', async () => {
    const originalFetch = globalThis.fetch;
    let mode = 'ok';
    globalThis.fetch = async (url) => {
      assert.equal(url, '/api/analytics/dashboard');
      if (mode === 'unauth') {
        return jsonResponse({ success: false, error: { message: 'Unauthorized' } }, 401);
      }
      return jsonResponse({ success: true, data: { totals: { totalAnalyses: 12 } } });
    };

    try {
      setAccessToken('m8b-token');
      const data = await fetchAnalyticsDashboard();
      assert.equal(data.totals.totalAnalyses, 12);

      mode = 'unauth';
      await assert.rejects(
        () => fetchAnalyticsDashboard(),
        (err) => err.status === 401
      );
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('Mission 8B pages remove localStorage/static clinical data and preserve cache isolation', () => {
    const root = process.cwd();
    const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

    const appJsx = read('src/App.jsx');
    assert.match(appJsx, /clearTenantQueryCache\(queryClient\)/);
    assert.match(read('src/utils/cacheIsolation.js'), /queryClient\.clear\(\)/);

    const billingJsx = read('src/pages/BillingPage.jsx');
    assert.doesNotMatch(billingJsx, /localStorage/);
    assert.match(billingJsx, /useInvoices/);
    assert.match(billingJsx, /useUpdateInvoiceStatus/);

    const doctorsJsx = read('src/pages/DoctorsPage.jsx');
    assert.doesNotMatch(doctorsJsx, /data\/doctors/);
    assert.match(doctorsJsx, /fetchDoctors/);

    const labJsx = read('src/pages/LaboratoryPage.jsx');
    assert.doesNotMatch(labJsx, /localStorage/);
    assert.match(labJsx, /fetchPatientLabReports/);
    assert.match(labJsx, /createLabReport/);

    const dashboardJsx = read('src/pages/DashboardPage.jsx');
    assert.doesNotMatch(dashboardJsx, /localStorage/);
    assert.doesNotMatch(dashboardJsx, /data\/doctors/);
    assert.doesNotMatch(dashboardJsx, /activityFeed/);
    assert.match(dashboardJsx, /Unavailable/);

    const staffJsx = read('src/pages/StaffPage.jsx');
    assert.doesNotMatch(staffJsx, /data\/staff/);
    assert.doesNotMatch(staffJsx, /\/rbac/);
    assert.match(staffJsx, /Workforce Management Not Supported by Backend/);
  });
});
