import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { setAccessToken } from '../src/api/client.js';
import {
  converseWithVikrant,
  downsampleTo16kHz,
  encodePcm16WavBase64,
  endVikrantSession,
  mapVoiceErrorMessage,
  synthesizeVikrantSpeech,
  transcribeVoiceAudio,
} from '../src/api/vikrantVoice.js';

describe('VIKRANT Phase 2 — Audio Encoding & React Voice Client', () => {
  test('encodes 48kHz Float32 audio into 16kHz mono RIFF/WAVE base64 and rejects empty audio', () => {
    const samples48k = new Float32Array(4800).fill(0.1);
    const downsampled = downsampleTo16kHz(samples48k, 48000);
    assert.equal(downsampled.length, 1600);

    const b64 = encodePcm16WavBase64(samples48k, 48000);
    const raw = Buffer.from(b64, 'base64');
    assert.equal(raw.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(raw.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(raw.readUInt32LE(24), 16000);

    assert.throws(() => encodePcm16WavBase64(new Float32Array(0), 16000), /empty/i);
    assert.throws(() => encodePcm16WavBase64(new Float32Array(20), 16000), /too short/i);
  });

  test('transcribe, converse (with session continuity), speak, and delete propagate auth token', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    setAccessToken('jwt-phase2-test');

    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.endsWith('/api/v1/voice/transcribe')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ text: 'book an appointment', language: 'en', confidence: 0.95 }),
        };
      }
      if (url.endsWith('/api/v1/voice/converse')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            session_id: 'sess-123',
            intent: 'book_appointment',
            response: 'Which specialty do you need?',
          }),
        };
      }
      if (url.endsWith('/api/v1/voice/speak')) {
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'audio/wav' }),
        };
      }
      if (url.includes('/api/v1/voice/sessions/sess-123')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ deleted: true, session_id: 'sess-123' }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    try {
      const stt = await transcribeVoiceAudio('UklGRg==');
      assert.equal(stt.text, 'book an appointment');

      const conv = await converseWithVikrant({
        text: stt.text,
        sessionId: null,
        patientId: 'pat-1',
        tenantId: 'ten-1',
      });
      assert.equal(conv.session_id, 'sess-123');
      assert.equal(conv.intent, 'book_appointment');

      const wavBlob = await synthesizeVikrantSpeech({ text: conv.response });
      assert.equal(wavBlob.size, 4);

      const del = await endVikrantSession('sess-123');
      assert.equal(del.deleted, true);

      assert.equal(calls.length, 4);
      for (const c of calls) {
        assert.equal(c.headers.Authorization, 'Bearer jwt-phase2-test');
      }
    } finally {
      setAccessToken(null);
      globalThis.fetch = originalFetch;
    }
  });

  test('handles 401 unauthorized, 403 tenant/role isolation, and 503 API unavailable', async () => {
    const originalFetch = globalThis.fetch;

    try {
      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ detail: 'JWT has expired.' }),
      });
      await assert.rejects(
        () => converseWithVikrant({ text: 'hello' }),
        (err) => err.status === 401 && /expired/i.test(err.message)
      );

      globalThis.fetch = async () => ({
        ok: false,
        status: 403,
        json: async () => ({ detail: 'Forbidden: cross-tenant access is not permitted.' }),
      });
      await assert.rejects(
        () => converseWithVikrant({ text: 'hello', tenantId: 'other-tenant' }),
        (err) => err.status === 403
      );

      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch');
      };
      await assert.rejects(
        () => transcribeVoiceAudio('UklGRg=='),
        (err) => err.status === 503 && err.code === 'SERVICE_UNAVAILABLE'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('maps browser mic permission denied and verifies component & App.jsx hygiene', () => {
    assert.match(
      mapVoiceErrorMessage({ name: 'NotAllowedError' }),
      /permission was denied/i
    );
    assert.match(
      mapVoiceErrorMessage({ status: 401 }),
      /session expired/i
    );
    assert.match(
      mapVoiceErrorMessage({ status: 403 }),
      /tenant scope/i
    );

    const widgetSrc = fs.readFileSync(
      path.resolve('src/components/voice/VikrantVoiceWidget.jsx'),
      'utf8'
    );
    const clientSrc = fs.readFileSync(
      path.resolve('src/api/vikrantVoice.js'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');

    assert.ok(!/localStorage|sessionStorage/i.test(widgetSrc + clientSrc));
    assert.ok(!/console\.log\(/i.test(widgetSrc + clientSrc));
    assert.ok(widgetSrc.includes('getUserMedia'));
    assert.ok(appSrc.includes('VikrantVoiceWidget'));
  });
});
