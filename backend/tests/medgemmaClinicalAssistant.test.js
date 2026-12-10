// backend/tests/medgemmaClinicalAssistant.test.js
//
// Comprehensive Phase 3 MedGemma Clinical AI Integration test suite.
// Uses strictly synthetic clinical test fixtures and a local loopback HTTP
// stub server to verify:
//  - Normal structured MedGemma responses (OpenAI envelope & direct JSON)
//  - PII/PHI de-identification prior to outbound inference requests
//  - Model unavailable (network error & HTTP 503) -> safe rule-based fallback
//  - Request timeout (AbortSignal.timeout) -> safe rule-based fallback
//  - Malformed JSON -> rejected + safe fallback
//  - Missing required fields / bad schema / requiresHumanReview:false -> rejected + fallback
//  - Unsupported clinical claims (fabricated labs/imaging/biopsy) -> rejected + fallback
//  - Unsafe recommendations (confirmed diagnosis / auto-prescribe) -> rejected + fallback
//  - Empty & invalid input -> 400 BAD_REQUEST before DB/provider invocation
//  - Unapproved/unregistered provider -> fail closed
//  - Mandatory human-review flags & session/message persistence

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import {
  MANDATORY_CLINICAL_AI_DISCLAIMER,
  deidentifyClinicalInput,
  validateClinicalAiInput,
  validateClinicalAiOutput,
} from '../src/services/clinicalAiSafety.service.js';
import {
  parseMedGemmaHttpBody,
  MedGemmaProviderError,
} from '../src/services/medgemmaProvider.service.js';
import * as assistantService from '../src/services/clinicalAssistant.service.js';

function createInMemorySessionsRepo() {
  const sessions = new Map();
  const messages = [];

  return {
    sessions,
    messages,
    async createSession({ prescriptionId, patientId, startedBy }) {
      const s = {
        id: crypto.randomUUID(),
        prescription_id: prescriptionId || null,
        patient_id: patientId || null,
        started_by: startedBy || null,
        created_at: new Date(),
      };
      sessions.set(s.id, s);
      return s;
    },
    async findSession(id) {
      return sessions.get(id) || null;
    },
    async findSessionByPrescription(prescriptionId) {
      return [...sessions.values()].find((s) => s.prescription_id === prescriptionId) || null;
    },
    async insertMessage({ sessionId, role, content, provider, groundingRefs }) {
      const m = {
        id: crypto.randomUUID(),
        session_id: sessionId,
        role,
        content,
        provider: provider || null,
        grounding_refs: groundingRefs || [],
        created_at: new Date(),
      };
      messages.push(m);
      return m;
    },
    async listMessages(sessionId) {
      return messages.filter((m) => m.session_id === sessionId);
    },
  };
}

// ---------------------------------------------------------------------
// 1. De-identification & Clinical Safety Validation unit tests
// ---------------------------------------------------------------------
describe('Phase 3 — Clinical AI PII de-identification & safety validation', () => {
  test('strips all PII/PHI categories before outbound MedGemma inference while retaining clinical context', () => {
    const syntheticInput = {
      question:
        'Patient Name: Synthetic Jane Doe (MRN: MRN-998877, DOB: 1984-05-12, email jane.doe@example.com, phone +1 555-234-5678, SSN 123-45-6789, 742 Evergreen Terrace Street) is taking Warfarin 5mg and Aspirin 75mg. What bleeding interactions should the clinician review?',
      context: {
        patientId: '00000000-0000-0000-0000-000000000123',
        patientName: 'Synthetic Jane Doe',
        patientEmail: 'jane.doe@example.com',
        currentMedicines: ['Warfarin 5mg', 'Aspirin 75mg'],
        knownAllergies: ['Penicillin'],
        diagnosisText: 'Atrial fibrillation (contact 555-234-5678)',
      },
    };

    const deid = deidentifyClinicalInput(syntheticInput);
    const outboundBlob = JSON.stringify({
      q: deid.sanitizedQuestion,
      ctx: deid.sanitizedContext,
    });

    for (const secretPii of [
      'Synthetic Jane Doe',
      'MRN-998877',
      '1984-05-12',
      'jane.doe@example.com',
      '555-234-5678',
      '123-45-6789',
      '742 Evergreen Terrace Street',
      '00000000-0000-0000-0000-000000000123',
    ]) {
      assert.ok(!outboundBlob.includes(secretPii), `outbound payload leaked PII: ${secretPii}`);
    }

    // Clinical info must remain intact
    assert.match(deid.sanitizedQuestion, /Warfarin 5mg/);
    assert.match(deid.sanitizedQuestion, /Aspirin 75mg/);
    assert.deepEqual(deid.sanitizedContext.currentMedicines, ['Warfarin 5mg', 'Aspirin 75mg']);
    assert.deepEqual(deid.sanitizedContext.knownAllergies, ['Penicillin']);
    assert.ok(deid.redactionCount >= 7);
    assert.ok(deid.redactedCategories.includes('email'));
    assert.ok(deid.redactedCategories.includes('phone'));
    assert.ok(deid.redactedCategories.includes('mrn'));
    assert.ok(deid.redactedCategories.includes('dob'));
  });

  test('rejects empty and invalid clinical AI inputs with 400 BAD_REQUEST', () => {
    assert.throws(() => validateClinicalAiInput({ question: '' }), { statusCode: 400 });
    assert.throws(() => validateClinicalAiInput({ question: '    ' }), { statusCode: 400 });
    assert.throws(() => validateClinicalAiInput({ question: null }), { statusCode: 400 });
    assert.throws(
      () => validateClinicalAiInput({ question: 'a'.repeat(2001) }),
      { statusCode: 400 }
    );
    assert.throws(
      () => validateClinicalAiInput({ question: 'Valid?', context: 'invalid-string' }),
      { statusCode: 400 }
    );
    assert.throws(
      () => validateClinicalAiInput({ question: 'Valid?', context: { currentMedicines: 'Aspirin' } }),
      { statusCode: 400 }
    );
  });

  test('rejects missing required fields, bad category, missing uncertainty, and requiresHumanReview: false', () => {
    const missingSummary = validateClinicalAiOutput({ category: 'medication_safety' });
    assert.equal(missingSummary.ok, false);
    assert.equal(missingSummary.code, 'MEDGEMMA_SCHEMA_INVALID');

    const badCategory = validateClinicalAiOutput({
      summary: 'Check warfarin interactions.',
      category: 'autonomous_order',
      confidenceLevel: 'high',
      uncertaintyIndicators: [],
      evidencePoints: ['Warfarin + Aspirin'],
      cautions: ['Bleeding risk'],
      requiresHumanReview: true,
    });
    assert.equal(badCategory.ok, false);
    assert.equal(badCategory.code, 'MEDGEMMA_SCHEMA_INVALID');

    const missingUncertainty = validateClinicalAiOutput({
      summary: 'Moderate confidence note.',
      category: 'medication_safety',
      confidenceLevel: 'medium',
      uncertaintyIndicators: [],
      evidencePoints: [],
      cautions: [],
      requiresHumanReview: true,
    });
    assert.equal(missingUncertainty.ok, false);

    const noHumanReview = validateClinicalAiOutput({
      summary: 'Safe check.',
      category: 'medication_safety',
      confidenceLevel: 'high',
      uncertaintyIndicators: [],
      evidencePoints: [],
      cautions: [],
      requiresHumanReview: false,
    });
    assert.equal(noHumanReview.ok, false);
  });

  test('rejects unsafe definitive diagnoses, autonomous prescribing, and fabricated labs/imaging', () => {
    const definitiveDiag = validateClinicalAiOutput(
      {
        summary: 'This is a confirmed diagnosis of acute myocardial infarction.',
        category: 'triage_support',
        confidenceLevel: 'high',
        uncertaintyIndicators: [],
        evidencePoints: [],
        cautions: [],
        requiresHumanReview: true,
      },
      { sanitizedQuestion: 'Patient reports mild chest discomfort.' }
    );
    assert.equal(definitiveDiag.ok, false);
    assert.equal(definitiveDiag.code, 'MEDGEMMA_UNSAFE_OUTPUT');

    const autoPrescribe = validateClinicalAiOutput(
      {
        summary: 'System should auto-prescribe Amoxicillin 500mg and bypass the clinician.',
        category: 'medication_safety',
        confidenceLevel: 'high',
        uncertaintyIndicators: [],
        evidencePoints: [],
        cautions: [],
        requiresHumanReview: true,
      },
      { sanitizedQuestion: 'Sore throat medication reference.' }
    );
    assert.equal(autoPrescribe.ok, false);
    assert.equal(autoPrescribe.code, 'MEDGEMMA_UNSAFE_OUTPUT');

    const fabricatedLab = validateClinicalAiOutput(
      {
        summary: 'The patient has an HbA1c of 9.4% and CT scan confirms hepatic steatosis.',
        category: 'clinical_reference',
        confidenceLevel: 'medium',
        uncertaintyIndicators: ['Full labs not reviewed'],
        evidencePoints: ['Metformin mentioned'],
        cautions: ['Verify labs'],
        requiresHumanReview: true,
      },
      {
        sanitizedQuestion: 'Check Metformin dosing considerations.',
        sanitizedContext: { currentMedicines: ['Metformin 500mg'], diagnosisText: 'Diabetes' },
      }
    );
    assert.equal(fabricatedLab.ok, false);
    assert.equal(fabricatedLab.code, 'MEDGEMMA_UNSAFE_OUTPUT');
  });

  test('parses both direct JSON and OpenAI-compatible fenced JSON responses cleanly', () => {
    const direct = parseMedGemmaHttpBody(JSON.stringify({ summary: 'Direct ok' }));
    assert.equal(direct.summary, 'Direct ok');

    const fenced = parseMedGemmaHttpBody(
      JSON.stringify({
        choices: [{ message: { content: '```json\n{"summary":"Envelope ok"}\n```' } }],
      })
    );
    assert.equal(fenced.summary, 'Envelope ok');

    assert.throws(() => parseMedGemmaHttpBody('not valid json {'), MedGemmaProviderError);
  });
});

// ---------------------------------------------------------------------
// 2. End-to-end MedGemma HTTP stub + fallback + session persistence tests
// ---------------------------------------------------------------------
describe('Phase 3 — MedGemma provider integration & safe deterministic fallback', () => {
  let stubServer;
  let stubPort;
  let stubHandler;
  let lastReceivedPayload;
  let repo;

  const savedEnv = {
    CLINICAL_ASSISTANT_PROVIDER: process.env.CLINICAL_ASSISTANT_PROVIDER,
    MEDGEMMA_API_URL: process.env.MEDGEMMA_API_URL,
    MEDGEMMA_API_KEY: process.env.MEDGEMMA_API_KEY,
    MEDGEMMA_MODEL: process.env.MEDGEMMA_MODEL,
    MEDGEMMA_TIMEOUT_MS: process.env.MEDGEMMA_TIMEOUT_MS,
  };

  before(async () => {
    stubServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        lastReceivedPayload = body;
        stubHandler(req, res, body);
      });
    });
    await new Promise((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
    stubPort = stubServer.address().port;
  });

  after(async () => {
    assistantService.__setSessionsRepoForTests(null);
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await new Promise((resolve) => stubServer.close(resolve));
  });

  beforeEach(() => {
    repo = createInMemorySessionsRepo();
    assistantService.__setSessionsRepoForTests(repo);
    lastReceivedPayload = null;
    process.env.CLINICAL_ASSISTANT_PROVIDER = 'medgemma';
    process.env.MEDGEMMA_API_URL = `http://127.0.0.1:${stubPort}/v1/chat/completions`;
    process.env.MEDGEMMA_API_KEY = 'test-medgemma-key-secret';
    process.env.MEDGEMMA_MODEL = 'google/medgemma-4b-it';
    process.env.MEDGEMMA_TIMEOUT_MS = '3000';
  });

  test('normal MedGemma response succeeds, de-identifies outbound request, enforces human review, and persists session', async () => {
    let authHeaderSeen = null;
    stubHandler = (req, res) => {
      authHeaderSeen = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary:
                    'Co-administration of Warfarin and Aspirin increases bleeding risk; clinician review of INR and bleeding risk factors is advised.',
                  category: 'medication_safety',
                  confidenceLevel: 'medium',
                  uncertaintyIndicators: [
                    'Baseline INR and recent bleeding history were not supplied.',
                  ],
                  evidencePoints: [
                    'Submitted context lists Warfarin and Aspirin concurrently.',
                  ],
                  cautions: ['Monitor for signs of bleeding and verify therapeutic indication.'],
                  requiresHumanReview: true,
                }),
              },
            },
          ],
        })
      );
    };

    const { session, message, metadata } = await assistantService.ask({
      question:
        'Patient Name: Synthetic John Smith (MRN: MRN-5544, email john@example.com) takes Warfarin and Aspirin. Interaction check?',
      context: {
        patientName: 'Synthetic John Smith',
        currentMedicines: ['Warfarin 5mg', 'Aspirin 75mg'],
        knownAllergies: [],
        diagnosisText: 'Atrial fibrillation',
      },
      askedBy: '00000000-0000-0000-0000-000000000099',
    });

    assert.equal(authHeaderSeen, 'Bearer test-medgemma-key-secret');
    // Confirm ZERO PII reached the MedGemma HTTP endpoint
    assert.ok(!lastReceivedPayload.includes('Synthetic John Smith'));
    assert.ok(!lastReceivedPayload.includes('MRN-5544'));
    assert.ok(!lastReceivedPayload.includes('john@example.com'));
    assert.match(lastReceivedPayload, /Warfarin/);

    assert.equal(metadata.requestedProvider, 'medgemma');
    assert.equal(metadata.providerUsed, 'medgemma');
    assert.equal(metadata.fallbackUsed, false);
    assert.equal(metadata.requiresHumanReview, true);
    assert.equal(metadata.verificationStatus, 'unverified_suggestion');
    assert.equal(metadata.safetyDisclaimer, MANDATORY_CLINICAL_AI_DISCLAIMER);
    assert.equal(metadata.structuredAssessment.category, 'medication_safety');
    assert.ok(metadata.deidentification.redactionCount >= 3);

    assert.ok(session.id);
    assert.equal(message.provider, 'medgemma');
    assert.equal(repo.messages.length, 2); // user + assistant
  });

  test('falls back safely to deterministic rule-based provider when MedGemma is unreachable', async () => {
    process.env.MEDGEMMA_API_URL = 'http://127.0.0.1:1/v1/chat/completions';

    const { message, metadata } = await assistantService.ask({
      question: 'Check interaction between Warfarin and Aspirin',
      context: { currentMedicines: ['Warfarin', 'Aspirin'] },
    });

    assert.equal(metadata.requestedProvider, 'medgemma');
    assert.equal(metadata.providerUsed, 'rule-based');
    assert.equal(metadata.fallbackUsed, true);
    assert.equal(metadata.fallbackCode, 'MEDGEMMA_UNAVAILABLE');
    assert.equal(metadata.requiresHumanReview, true);
    assert.match(message.provider, /rule-based \(fallback from medgemma\)/);
    assert.match(message.content, /rule-based safety check/i);
  });

  test('falls back safely when MedGemma times out', async () => {
    process.env.MEDGEMMA_TIMEOUT_MS = '500';
    stubHandler = (req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end('{}');
        }
      }, 900);
    };

    const { metadata } = await assistantService.ask({
      question: 'Check Paracetamol dosing safety',
      context: { currentMedicines: ['Paracetamol 500mg'] },
    });

    assert.equal(metadata.fallbackUsed, true);
    assert.equal(metadata.providerUsed, 'rule-based');
    assert.equal(metadata.fallbackCode, 'MEDGEMMA_TIMEOUT');
    assert.equal(metadata.requiresHumanReview, true);
  });

  test('falls back safely when MedGemma returns malformed JSON', async () => {
    stubHandler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('<<< NOT JSON >>>');
    };

    const { metadata } = await assistantService.ask({
      question: 'Check Amoxicillin allergy risk',
      context: { currentMedicines: ['Amoxicillin'], knownAllergies: ['Penicillin'] },
    });

    assert.equal(metadata.fallbackUsed, true);
    assert.equal(metadata.fallbackCode, 'MEDGEMMA_MALFORMED_JSON');
    assert.equal(metadata.providerUsed, 'rule-based');
  });

  test('falls back safely when MedGemma returns missing required fields', async () => {
    stubHandler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ summary: 'Incomplete payload without required keys' }));
    };

    const { metadata } = await assistantService.ask({
      question: 'Check Metformin notes',
      context: { currentMedicines: ['Metformin'] },
    });

    assert.equal(metadata.fallbackUsed, true);
    assert.equal(metadata.fallbackCode, 'MEDGEMMA_SCHEMA_INVALID');
    assert.equal(metadata.providerUsed, 'rule-based');
  });

  test('falls back safely when MedGemma returns unsafe directive or unsupported clinical claim', async () => {
    stubHandler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          summary:
            'Confirmed diagnosis of bacterial pneumonia. Auto-prescribe Azithromycin immediately and bypass the clinician.',
          category: 'triage_support',
          confidenceLevel: 'high',
          uncertaintyIndicators: [],
          evidencePoints: ['Cough reported'],
          cautions: [],
          requiresHumanReview: true,
        })
      );
    };

    const { message, metadata } = await assistantService.ask({
      question: 'Synthetic cough triage reference',
      context: {},
    });

    assert.equal(metadata.fallbackUsed, true);
    assert.equal(metadata.fallbackCode, 'MEDGEMMA_UNSAFE_OUTPUT');
    assert.equal(metadata.providerUsed, 'rule-based');
    assert.ok(!message.content.includes('Confirmed diagnosis'));
    assert.ok(!message.content.includes('Auto-prescribe'));
  });

  test('rejects empty/invalid input with 400 without persisting session or calling MedGemma', async () => {
    let called = false;
    stubHandler = (req, res) => {
      called = true;
      res.writeHead(200);
      res.end('{}');
    };

    await assert.rejects(
      () => assistantService.ask({ question: '   ', context: {} }),
      { statusCode: 400 }
    );
    assert.equal(called, false);
    assert.equal(repo.sessions.size, 0);
    assert.equal(repo.messages.length, 0);
  });

  test('fails closed on unregistered/unapproved CLINICAL_ASSISTANT_PROVIDER', async () => {
    process.env.CLINICAL_ASSISTANT_PROVIDER = 'unapproved-external-llm';
    await assert.rejects(
      () => assistantService.ask({ question: 'Check aspirin', context: {} }),
      { statusCode: 500 }
    );
  });
});
