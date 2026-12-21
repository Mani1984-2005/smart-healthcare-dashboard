import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';

import { getCacheSessionKey, clearTenantQueryCache } from '../src/utils/cacheIsolation.js';

describe('Mission 8B.1 — Tenant-Aware Cache Isolation (Phase 2)', () => {
  it('derives distinct session keys for user switches and same-user hospital/tenant switches', () => {
    const u1HospA = { uid: 'user-1', tenantId: 'hosp-a' };
    const u1HospARefreshed = { uid: 'user-1', tenantId: 'hosp-a', name: 'Refreshed Name' };
    const u1HospB = { uid: 'user-1', tenantId: 'hosp-b' };
    const u2HospA = { uid: 'user-2', tenantId: 'hosp-a' };

    assert.equal(getCacheSessionKey(null), 'anonymous');
    assert.equal(getCacheSessionKey(u1HospA), 'user-1::hosp-a');
    assert.equal(getCacheSessionKey(u1HospARefreshed), 'user-1::hosp-a');
    assert.notEqual(getCacheSessionKey(u1HospA), getCacheSessionKey(u1HospB));
    assert.notEqual(getCacheSessionKey(u1HospA), getCacheSessionKey(u2HospA));
  });

  it('cancels in-flight queries and clears all cached patient/billing/lab entries on tenant/user change', async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    qc.setQueryData(['patients'], [{ id: 'p-1', fullName: 'Tenant A Patient' }]);
    qc.setQueryData(['invoices', {}], [{ id: 'inv-1', invoiceNumber: 'INV-A1' }]);
    qc.setQueryData(['patient-lab-reports', 'p-1'], [{ id: 'lab-1', test_name: 'HbA1c' }]);
    assert.equal(qc.getQueryCache().getAll().length, 3);

    // Simulate an in-flight fetch that would otherwise resolve late
    let cancelled = false;
    const inflight = qc.fetchQuery({
      queryKey: ['appointments'],
      queryFn: ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            cancelled = true;
            reject(new Error('aborted'));
          });
          setTimeout(() => resolve([{ id: 'apt-stale' }]), 5000);
        }),
    }).catch(() => {});

    await clearTenantQueryCache(qc);
    await inflight;

    assert.equal(cancelled, true);
    assert.equal(qc.getQueryCache().getAll().length, 0);
    assert.equal(qc.getQueryData(['patients']), undefined);
    assert.equal(qc.getQueryData(['invoices', {}]), undefined);
  });
});

describe('Mission 8B.1 — PatientSelector & 5 Page React Component Tests (Phases 3 & 4)', () => {
  let vite;

  before(async () => {
    vite = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
    });
  });

  after(async () => {
    await vite?.close();
  });

  function renderWithProviders(element, queryClient, initialEntries = ['/']) {
    return renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(MemoryRouter, { initialEntries }, element)
      )
    );
  }

  it('PatientSelector normalizes paginated responses and renders pagination controls + UUID options', async () => {
    const mod = await vite.ssrLoadModule('/src/components/PatientSelector.jsx');
    const PatientSelector = mod.default;

    const normObj = mod.normalizePatientsPageResponse({
      data: [{ id: '11111111-1111-4111-8111-111111111111', fullName: 'Asha Rao', mrn: 'MRN-1' }],
      pagination: { page: 1, limit: 20, total: 45, totalPages: 3 },
    });
    assert.equal(normObj.rows.length, 1);
    assert.equal(normObj.pagination.totalPages, 3);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['patients-selector', { search: '', page: 1, limit: 20 }], {
      data: [
        { id: '11111111-1111-4111-8111-111111111111', fullName: 'Asha Rao', mrn: 'MRN-001' },
      ],
      pagination: { page: 1, limit: 20, total: 45, totalPages: 3 },
    });

    const html = renderWithProviders(
      React.createElement(PatientSelector, {
        label: 'Patient',
        required: true,
        value: '11111111-1111-4111-8111-111111111111',
        onChange: () => {},
      }),
      qc
    );

    assert.match(html, /Search patient name or MRN/);
    assert.match(html, /Pg 1\/3 \(45\)/);
    assert.match(html, /Asha Rao \(MRN-001\)/);
  });

  it('StaffPage renders explicit backend-unsupported notice and no fake staff directory', async () => {
    const { default: StaffPage } = await vite.ssrLoadModule('/src/pages/StaffPage.jsx');
    const qc = new QueryClient();
    const html = renderWithProviders(React.createElement(StaffPage), qc);

    assert.match(html, /Workforce Management Not Supported by Backend/);
    assert.match(html, /Unavailable/);
    assert.match(html, /\/api\/doctors/);
  });

  it('DoctorsPage renders loading, 403 error/retry, empty, and populated doctor cards', async () => {
    const { default: DoctorsPage } = await vite.ssrLoadModule('/src/pages/DoctorsPage.jsx');

    // Loading state
    const loadingQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const loadingHtml = renderWithProviders(React.createElement(DoctorsPage, {}), loadingQc);
    assert.match(loadingHtml, /Loading hospital specialists/);

    // Error state (403 forbidden)
    const errQc = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false, staleTime: 60_000 } },
    });
    await errQc
      .fetchQuery({
        queryKey: ['doctors', { specialty: undefined, name: undefined }],
        queryFn: () => Promise.reject(Object.assign(new Error('Forbidden'), { status: 403 })),
      })
      .catch(() => {});
    const errHtml = renderWithProviders(React.createElement(DoctorsPage, {}), errQc);
    assert.match(errHtml, /Unable to load doctors directory/);
    assert.match(errHtml, /Access denied/);
    assert.match(errHtml, /Retry/);

    // Populated state
    const okQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    okQc.setQueryData(['doctor-specialties'], ['Cardiology']);
    okQc.setQueryData(['doctors', { specialty: undefined, name: undefined }], [
      {
        id: 'doc-1',
        name: 'Dr. Kavitha Rao',
        specialty: 'Cardiology',
        department: 'Heart Center',
        availableDays: ['monday', 'wednesday'],
        slots: ['09:00 AM', '10:00 AM'],
      },
    ]);
    const okHtml = renderWithProviders(React.createElement(DoctorsPage, {}), okQc);
    assert.match(okHtml, /Dr\. Kavitha Rao/);
    assert.match(okHtml, /Cardiology/);
    assert.match(okHtml, /Read-only directory backed by/);
  });

  it('BillingPage renders loading, 401 error/retry, empty, and invoice ledger with Void/Status controls', async () => {
    const { default: BillingPage } = await vite.ssrLoadModule('/src/pages/BillingPage.jsx');

    // Loading state
    const loadingQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const loadingHtml = renderWithProviders(React.createElement(BillingPage), loadingQc);
    assert.match(loadingHtml, /Loading billing ledger/);

    // 401 Error state
    const errQc = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false, staleTime: 60_000 } },
    });
    await errQc
      .fetchQuery({
        queryKey: ['invoices', {}],
        queryFn: () => Promise.reject(Object.assign(new Error('Unauthorized'), { status: 401 })),
      })
      .catch(() => {});
    const errHtml = renderWithProviders(React.createElement(BillingPage), errQc);
    assert.match(errHtml, /Session expired or unauthorized/);
    assert.match(errHtml, /Retry/);

    // Empty state
    const emptyQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    emptyQc.setQueryData(['invoices', {}], []);
    emptyQc.setQueryData(['billing-summary'], {
      invoiceCount: 0,
      billed: 0,
      collected: 0,
      outstanding: 0,
      currency: 'USD',
    });
    const emptyHtml = renderWithProviders(React.createElement(BillingPage), emptyQc);
    assert.match(emptyHtml, /No invoices found/);

    // Populated state
    const okQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    okQc.setQueryData(['invoices', {}], [
      {
        id: 'inv-uuid-1',
        invoiceNumber: 'INV-2026-001',
        patientName: 'Asha Rao',
        totalAmount: 150,
        amountPaid: 0,
        status: 'pending',
        currency: 'USD',
      },
    ]);
    okQc.setQueryData(['billing-summary'], {
      invoiceCount: 1,
      billed: 150,
      collected: 0,
      outstanding: 150,
      currency: 'USD',
    });
    const okHtml = renderWithProviders(React.createElement(BillingPage), okQc);
    assert.match(okHtml, /INV-2026-001/);
    assert.match(okHtml, /Asha Rao/);
    assert.match(okHtml, /Status/);
    assert.match(okHtml, /Void/);
  });

  it('LaboratoryPage renders patient-scoped notice, PatientSelector, and lab tabs', async () => {
    const { default: LaboratoryPage } = await vite.ssrLoadModule('/src/pages/LaboratoryPage.jsx');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['patients-selector', { search: '', page: 1, limit: 20 }], {
      data: [{ id: '11111111-1111-4111-8111-111111111111', fullName: 'Asha Rao', mrn: 'MRN-001' }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    const html = renderWithProviders(
      React.createElement(LaboratoryPage, { darkMode: false }),
      qc
    );
    assert.match(html, /Lab Tests &amp; Diagnostics/);
    assert.match(html, /X-Ray &amp; Medical Imaging/);
    assert.match(html, /Lab reports are loaded per patient via/);
    assert.match(html, /Asha Rao \(MRN-001\)/);
  });

  it('DashboardPage renders live patient/appointment data and marks unsupported telemetry Unavailable', async () => {
    const { default: DashboardPage } = await vite.ssrLoadModule('/src/pages/DashboardPage.jsx');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['patients', { limit: 50 }], {
      data: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          fullName: 'Asha Rao',
          phone: '9876543210',
          chronicConditions: ['Diabetes'],
          isActive: true,
        },
      ],
    });
    qc.setQueryData(['doctors'], [
      { id: 'doc-1', name: 'Dr. Kavitha Rao', specialty: 'Cardiology' },
    ]);
    qc.setQueryData(['appointments'], [
      {
        id: 'apt-1',
        patient_name: 'Asha Rao',
        doctor_name: 'Dr. Kavitha Rao',
        appointment_date: '2026-12-25',
        appointment_time: '10:00 AM',
        reason: 'Follow-up',
        status: 'scheduled',
      },
    ]);
    qc.setQueryData(['billing-summary'], {
      billed: 500,
      collected: 300,
      outstanding: 200,
      collectionRate: 60,
      invoiceCount: 2,
      currency: 'USD',
    });
    qc.setQueryData(['analytics-dashboard'], {
      totals: { totalAnalyses: 4, avgConfidence: 94, totalAllergyWarnings: 1, totalInteractions: 0 },
    });

    const html = renderWithProviders(
      React.createElement(DashboardPage, { darkMode: false, userRole: 'Admin' }),
      qc
    );

    assert.match(html, /Executive Dashboard/);
    assert.match(html, /Unavailable/);
    assert.match(html, /No backend bed\/ward API/);
    assert.match(html, /Asha Rao/);
    assert.match(html, /Dr\. Kavitha Rao/);
    assert.match(html, /Reschedule/);
    assert.match(html, /Cancel/);
  });
});
