// src/api/vikrantVoice.js
// Client for the local VIKRANT FastAPI voice service (http://127.0.0.1:8000).
// Reuses MediCare Pro's in-memory Bearer token from client.js; never stores tokens
// in Web Storage and never logs spoken text or patient data.

import { getAccessToken } from './client.js';

export const VIKRANT_STATES = {
  IDLE: 'idle',
  RECORDING: 'recording',
  PROCESSING: 'processing',
  SPEAKING: 'speaking',
  ERROR: 'error',
};

export function mapVoiceErrorMessage(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Allow microphone access in your browser to use push-to-talk.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone device was detected by the browser.';
  }
  if (err?.status === 401) {
    return 'Authentication required or session expired. Sign in again to continue.';
  }
  if (err?.status === 403) {
    return 'Access denied for this patient or tenant scope.';
  }
  if (err?.status === 429) {
    return 'Too many voice requests. Please wait a moment and try again.';
  }
  return err?.message || 'Unable to process voice request.';
}

export function getVikrantBaseUrl() {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_VIKRANT_API_URL
      ? String(import.meta.env.VITE_VIKRANT_API_URL).trim().replace(/\/+$/, '')
      : '';
  return configured || 'http://127.0.0.1:8000';
}

function buildAuthHeaders(extra = {}) {
  const headers = { ...extra };
  const token = getAccessToken();
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function makeError(message, status = 0, code = 'VIKRANT_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function handleJsonResponse(res) {
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const detail =
      payload?.detail ||
      payload?.message ||
      `Voice service returned HTTP ${res.status}.`;
    const code =
      res.status === 401
        ? 'UNAUTHORIZED'
        : res.status === 403
          ? 'FORBIDDEN'
          : res.status === 429
            ? 'RATE_LIMITED'
            : res.status === 503
              ? 'SERVICE_UNAVAILABLE'
              : 'VIKRANT_HTTP_ERROR';
    throw makeError(detail, res.status, code);
  }
  return payload ?? {};
}

export function downsampleTo16kHz(samples, inputSampleRate) {
  if (!samples || samples.length === 0) {
    throw makeError('Recorded audio buffer is empty.', 400, 'EMPTY_AUDIO');
  }
  if (!inputSampleRate || inputSampleRate <= 0) {
    throw makeError('Invalid audio sample rate.', 400, 'INVALID_SAMPLE_RATE');
  }
  if (inputSampleRate === 16000) {
    return samples instanceof Float32Array ? samples : new Float32Array(samples);
  }
  const ratio = inputSampleRate / 16000;
  const targetLength = Math.max(1, Math.round(samples.length / ratio));
  const result = new Float32Array(targetLength);
  for (let i = 0; i < targetLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += samples[j];
      count += 1;
    }
    result[i] = count > 0 ? sum / count : samples[Math.min(start, samples.length - 1)];
  }
  return result;
}

export function encodePcm16WavBase64(floatSamples, sampleRate = 16000) {
  const mono16k = downsampleTo16kHz(floatSamples, sampleRate);
  if (mono16k.length < 160) {
    throw makeError('Recording is too short. Please speak a little longer.', 400, 'EMPTY_AUDIO');
  }

  const numBytes = mono16k.length * 2;
  const buffer = new ArrayBuffer(44 + numBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + numBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true);
  view.setUint32(28, 16000 * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, numBytes, true);

  let offset = 44;
  for (let i = 0; i < mono16k.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, mono16k[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function safeFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw makeError(
      'Unable to reach local VIKRANT voice service on 127.0.0.1:8000.',
      503,
      'SERVICE_UNAVAILABLE'
    );
  }
}

export async function checkVikrantHealth({ signal } = {}) {
  const res = await safeFetch(`${getVikrantBaseUrl()}/health`, {
    method: 'GET',
    ...(signal ? { signal } : {}),
  });
  return handleJsonResponse(res);
}

export async function transcribeVoiceAudio(audioBase64, { signal } = {}) {
  if (!audioBase64 || typeof audioBase64 !== 'string') {
    throw makeError('Audio payload is required for transcription.', 400, 'EMPTY_AUDIO');
  }
  const res = await safeFetch(`${getVikrantBaseUrl()}/api/v1/voice/transcribe`, {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ audio_base64: audioBase64 }),
    ...(signal ? { signal } : {}),
  });
  return handleJsonResponse(res);
}

export async function converseWithVikrant(
  { text, sessionId = null, patientId = null, tenantId = null },
  { signal } = {}
) {
  if (!text || !String(text).trim()) {
    throw makeError('Utterance text cannot be empty.', 400, 'EMPTY_TEXT');
  }
  const body = {
    text: String(text).trim(),
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(patientId ? { patient_id: patientId } : {}),
    ...(tenantId ? { tenant_id: tenantId } : {}),
  };
  const res = await safeFetch(`${getVikrantBaseUrl()}/api/v1/voice/converse`, {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  return handleJsonResponse(res);
}

export async function synthesizeVikrantSpeech(
  { text, rate = null, volume = null, voice = null },
  { signal } = {}
) {
  if (!text || !String(text).trim()) {
    throw makeError('Speech text cannot be empty.', 400, 'EMPTY_TEXT');
  }
  const body = {
    text: String(text).trim(),
    ...(rate !== null ? { rate } : {}),
    ...(volume !== null ? { volume } : {}),
    ...(voice ? { voice } : {}),
  };
  const res = await safeFetch(`${getVikrantBaseUrl()}/api/v1/voice/speak`, {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    await handleJsonResponse(res);
  }
  return res.blob();
}

export async function endVikrantSession(sessionId, { signal } = {}) {
  if (!sessionId) return { deleted: false, session_id: '' };
  const res = await safeFetch(
    `${getVikrantBaseUrl()}/api/v1/voice/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(),
      ...(signal ? { signal } : {}),
    }
  );
  return handleJsonResponse(res);
}
