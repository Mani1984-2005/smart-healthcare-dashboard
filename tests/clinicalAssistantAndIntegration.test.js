// tests/clinicalAssistantAndIntegration.test.js
// Frontend integration, safety, AbortSignal propagation, and routing tests for
// Phase 4.4 (Clinical AI, Prescription OCR, Patients, Dashboard, Navbar/App).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setAccessToken, getAccessToken } from '../src/api/client.js';
import { deletePatient } from '../src/api/patients.js';
import {
  CLINICAL_AI_DISCLAIMER,
  fetchClinicalAssistantStatus,
  queryClinicalAssistant,
} from '../src/api/clinicalAssistant.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Clinical AI API client & in-memory token propagation', () => {
  test('fetchClinicalAssistantStatus forwards AbortSignal and in-memory Bearer token', async () => {
    const originalFetch = globalThis.fetch;
    let captured = null;
    const controller = new AbortController();

    globalThis.fetch = async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({
          success: true,
          data: {
            activeProvider: 'rule-based-fallback',
            medgemmaConfigured: false,
            requiresHumanReview: true,
          },
        }),
      };
    };

    try {
      setAccessToken('ephemeral-test-token');
      assert.equal(getAccessToken(), 'ephemeral-test-token');

      const status = await fetchClinicalAssistantStatus({ signal: controller.signal });
      assert.equal(captured.url, '/api/clinical-assistant/status');
      assert.equal(captured.options.signal, controller.signal);
      assert.equal(captured.options.headers.Authorization, 'Bearer ephemeral-test-token');
      assert.equal(status.requiresHumanReview, true);
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('queryClinicalAssistant normalizes comma-separated medicines/allergies and forwards AbortSignal', async () => {
    const originalFetch = globalThis.fetch;
    let capturedBody = null;
    let capturedSignal = null;
    const controller = new AbortController();

    globalThis.fetch = async (_url, options) => {
      capturedBody = JSON.parse(options.body);
      capturedSignal = options.signal;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({
          success: true,
          data: {
            sessionId: '11111111-1111-4111-8111-111111111111',
            provider: 'rule-based-fallback',
            verificationStatus: 'unverified_suggestion',
            answer: 'Advisory guidance',
          },
        }),
      };
    };

    try {
      const result = await queryClinicalAssistant(
        {
          query: 'Check Warfarin and Aspirin interaction',
          currentMedicines: 'Warfarin 5mg, Aspirin 75mg',
          knownAllergies: 'Penicillin, Sulfa',
          diagnosisText: 'Atrial fibrillation',
        },
        { signal: controller.signal }
      );

      assert.equal(capturedSignal, controller.signal);
      assert.equal(capturedBody.question, 'Check Warfarin and Aspirin interaction');
      assert.equal(capturedBody.query, undefined);
      assert.deepEqual(capturedBody.currentMedicines, ['Warfarin 5mg', 'Aspirin 75mg']);
      assert.deepEqual(capturedBody.knownAllergies, ['Penicillin', 'Sulfa']);
      assert.equal(capturedBody.diagnosisText, 'Atrial fibrillation');
      assert.equal(result.verificationStatus, 'unverified_suggestion');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('deletePatient sends DELETE /api/patients/:id with AbortSignal', async () => {
    const originalFetch = globalThis.fetch;
    let captured = null;
    const controller = new AbortController();

    globalThis.fetch = async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({ success: true, data: { id: 'abc', isActive: false } }),
      };
    };

    try {
      const res = await deletePatient('abc', { signal: controller.signal });
      assert.equal(captured.url, '/api/patients/abc');
      assert.equal(captured.options.method, 'DELETE');
      assert.equal(captured.options.signal, controller.signal);
      assert.equal(res.success, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Phase 4.4 Frontend Routing, Safety & Live-Data Invariants', () => {
  test('App.jsx and Navbar.jsx expose both Prescription OCR and Clinical AI and wire navigate events', () => {
    const appSrc = read('src/App.jsx');
    const navSrc = read('src/components/Navbar.jsx');

    assert.match(appSrc, /lazy\(\(\) => import\("\.\/pages\/ClinicalAssistantPage"\)\)/);
    assert.match(appSrc, /path="\/clinical-assistant"/);
    assert.match(appSrc, /addEventListener\("navigate"/);
    assert.ok(navSrc.includes('"Prescription OCR"'));
    assert.ok(navSrc.includes('"Clinical AI"'));
  });

  test('ClinicalAssistantPage enforces mandatory advisory disclaimer and clean hygiene', () => {
    const src = read('src/pages/ClinicalAssistantPage.jsx');
    assert.ok(CLINICAL_AI_DISCLAIMER.includes('unverified advisory suggestion'));
    assert.ok(src.includes('CLINICAL_AI_DISCLAIMER'));
    assert.ok(src.includes('Unverified Suggestion'));
    assert.ok(src.includes('new AbortController()'));
    assert.ok(!/localStorage|sessionStorage/i.test(src));
  });

  test('PatientsPage persists deletions via deletePatient and supports safe CSV export', () => {
    const src = read('src/pages/PatientsPage.jsx');
    assert.match(src, /import \{[^}]*deletePatient[^}]*\} from "\.\.\/api\/patients"/);
    assert.match(src, /await deletePatient\(id\)/);
    assert.match(src, /handleExportCsv/);
  });

  test('DashboardPage loads live patients without localStorage patient persistence, Math.random charts, or mojibake', () => {
    const src = read('src/pages/DashboardPage.jsx');
    assert.match(src, /fetchPatients\(\{ limit: 50 \}/);
    assert.match(src, /new AbortController\(\)/);
    assert.ok(!src.includes('localStorage.getItem("patients")'));
    assert.ok(!src.includes('localStorage.setItem("patients"'));
    assert.ok(!/Math\.random\(\)\s*\*\s*(80000|40|35)/.test(src));
    assert.ok(!src.includes('"??"'));
    assert.ok(!src.includes('"?????"'));
  });
});
