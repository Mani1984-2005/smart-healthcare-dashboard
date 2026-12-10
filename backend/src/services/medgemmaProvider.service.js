// backend/src/services/medgemmaProvider.service.js
//
// Modular MedGemma 1.5 4B (google/medgemma-1.5-4b-it) clinical intelligence
// provider abstraction supporting:
//  1. Hugging Face / local OpenAI-compatible inference (HF Inference Endpoints, vLLM, TGI)
//  2. Google Cloud Vertex AI Model Garden endpoints
//  3. Configurable external MedGemma-compatible HTTPS endpoints
//
// Strict Integrity & Security Principles:
//  - Never calls Gemini API and labels it as MedGemma.
//  - Never invents a MedGemma endpoint or fabricates AI responses when unconfigured.
//  - De-identifies all patient PII/PHI via clinicalAiSafety.service.js BEFORE
//    any outbound network request leaves the backend.
//  - Enforces HTTPS + SSRF protection in production, strict timeout, caller
//    AbortSignal cancellation, and controlled bounded retries for transient 5xx/429.
//  - Preserves 100% backward compatibility with clinicalAssistant.service.js.

import {
  ALLOWED_CLINICAL_AI_CATEGORIES,
  ALLOWED_CONFIDENCE_LEVELS,
  MANDATORY_CLINICAL_AI_DISCLAIMER,
  deidentifyClinicalInput,
  validateClinicalAiOutput,
} from './clinicalAiSafety.service.js';

export const DEFAULT_MEDGEMMA_MODEL = 'google/medgemma-1.5-4b-it';

export const MEDGEMMA_PROVIDERS = Object.freeze({
  HUGGINGFACE: 'huggingface',
  VERTEX_AI: 'vertex_ai',
  EXTERNAL: 'external',
});

const SUPPORTED_PROVIDER_LIST = Object.values(MEDGEMMA_PROVIDERS);
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export class MedGemmaProviderError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'MedGemmaProviderError';
    this.code = code;
    this.details = details;
  }
}

export function isDisallowedProductionHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // IPv4 loopback, link-local (169.254.x.x cloud metadata), and RFC1918 private ranges
  if (/^127\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const match172 = host.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function normalizeProviderType(rawProvider, envLookup) {
  const explicit = String(rawProvider || '').trim().toLowerCase();
  if (explicit) {
    if (explicit === 'hf' || explicit === 'huggingface' || explicit === 'local' || explicit === 'vllm') {
      return MEDGEMMA_PROVIDERS.HUGGINGFACE;
    }
    if (explicit === 'vertex' || explicit === 'vertex_ai' || explicit === 'vertexai') {
      return MEDGEMMA_PROVIDERS.VERTEX_AI;
    }
    if (explicit === 'external' || explicit === 'custom' || explicit === 'medgemma') {
      return MEDGEMMA_PROVIDERS.EXTERNAL;
    }
    return explicit; // preserve unknown value so validation can fail closed
  }

  if (
    envLookup.vertexEndpointUrl ||
    (envLookup.vertexProjectId && envLookup.vertexLocation && envLookup.vertexEndpointId)
  ) {
    return MEDGEMMA_PROVIDERS.VERTEX_AI;
  }
  if (envLookup.hfEndpointUrl) {
    return MEDGEMMA_PROVIDERS.HUGGINGFACE;
  }
  return MEDGEMMA_PROVIDERS.EXTERNAL;
}

function buildVertexEndpointUrl({ vertexEndpointUrl, vertexProjectId, vertexLocation, vertexEndpointId }) {
  if (vertexEndpointUrl) return vertexEndpointUrl;
  if (vertexProjectId && vertexLocation && vertexEndpointId) {
    const safeLoc = encodeURIComponent(vertexLocation);
    const safeProj = encodeURIComponent(vertexProjectId);
    const safeEndpoint = encodeURIComponent(vertexEndpointId);
    return `https://${safeLoc}-aiplatform.googleapis.com/v1/projects/${safeProj}/locations/${safeLoc}/endpoints/${safeEndpoint}:predict`;
  }
  return '';
}

/**
 * Resolves full modular MedGemma provider configuration across Hugging Face /
 * local OpenAI-compatible inference, Vertex AI Model Garden, and external
 * compatible MedGemma servers. Never hardcodes credentials or URLs.
 */
export function resolveMedGemmaProviderConfig(overrides = {}) {
  const vertexEndpointUrl = (overrides.vertexEndpointUrl ?? process.env.MEDGEMMA_VERTEX_ENDPOINT_URL ?? '').trim();
  const vertexProjectId = (overrides.vertexProjectId ?? process.env.MEDGEMMA_VERTEX_PROJECT_ID ?? '').trim();
  const vertexLocation = (overrides.vertexLocation ?? process.env.MEDGEMMA_VERTEX_LOCATION ?? '').trim();
  const vertexEndpointId = (overrides.vertexEndpointId ?? process.env.MEDGEMMA_VERTEX_ENDPOINT_ID ?? '').trim();
  const vertexAccessToken = (overrides.vertexAccessToken ?? process.env.MEDGEMMA_VERTEX_ACCESS_TOKEN ?? '').trim();

  const hfEndpointUrl = (overrides.hfEndpointUrl ?? process.env.MEDGEMMA_HF_ENDPOINT_URL ?? '').trim();
  const hfApiToken = (overrides.hfApiToken ?? process.env.MEDGEMMA_HF_API_TOKEN ?? '').trim();

  const genericApiUrl = (overrides.apiUrl ?? process.env.MEDGEMMA_API_URL ?? '').trim();
  const genericApiKey = (overrides.apiKey ?? process.env.MEDGEMMA_API_KEY ?? '').trim();

  const providerType = normalizeProviderType(
    overrides.providerType ?? process.env.MEDGEMMA_PROVIDER,
    { vertexEndpointUrl, vertexProjectId, vertexLocation, vertexEndpointId, hfEndpointUrl }
  );

  let apiUrl = '';
  let apiKey = '';
  if (providerType === MEDGEMMA_PROVIDERS.VERTEX_AI) {
    apiUrl = buildVertexEndpointUrl({
      vertexEndpointUrl: vertexEndpointUrl || genericApiUrl,
      vertexProjectId,
      vertexLocation,
      vertexEndpointId,
    });
    apiKey = vertexAccessToken || genericApiKey;
  } else if (providerType === MEDGEMMA_PROVIDERS.HUGGINGFACE) {
    apiUrl = hfEndpointUrl || genericApiUrl;
    apiKey = hfApiToken || genericApiKey;
  } else {
    apiUrl = genericApiUrl;
    apiKey = genericApiKey;
  }

  const model = (overrides.model ?? process.env.MEDGEMMA_MODEL ?? DEFAULT_MEDGEMMA_MODEL).trim() || DEFAULT_MEDGEMMA_MODEL;

  const rawTimeout = Number(overrides.timeoutMs ?? process.env.MEDGEMMA_TIMEOUT_MS ?? 20000);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.max(500, Math.min(60000, Math.round(rawTimeout)))
    : 20000;

  const rawRetries = Number(overrides.maxRetries ?? process.env.MEDGEMMA_MAX_RETRIES ?? 1);
  const maxRetries = Number.isFinite(rawRetries)
    ? Math.max(0, Math.min(2, Math.round(rawRetries)))
    : 1;

  const rawRetryDelay = Number(overrides.retryBaseDelayMs ?? 250);
  const retryBaseDelayMs = Number.isFinite(rawRetryDelay)
    ? Math.max(10, Math.min(3000, Math.round(rawRetryDelay)))
    : 250;

  return {
    providerType,
    providerSupported: SUPPORTED_PROVIDER_LIST.includes(providerType),
    apiUrl,
    apiKey,
    model,
    timeoutMs,
    maxRetries,
    retryBaseDelayMs,
    hasCredentials: Boolean(apiKey),
  };
}

/**
 * Backward-compatible config accessor used by existing clinicalAssistant controller & tests.
 */
export function getMedGemmaConfig(overrides = {}) {
  const resolved = resolveMedGemmaProviderConfig(overrides);
  return {
    apiUrl: resolved.apiUrl,
    apiKey: resolved.apiKey,
    model: resolved.model,
    timeoutMs: resolved.timeoutMs,
    providerType: resolved.providerType,
    maxRetries: resolved.maxRetries,
  };
}

/**
 * Safe non-secret deployment readiness report for health checks and UI status indicators.
 * Never returns API keys, access tokens, or raw URL query parameters.
 */
export function getMedGemmaDeploymentStatus(overrides = {}) {
  const cfg = resolveMedGemmaProviderConfig(overrides);
  const missingConfiguration = [];

  if (!cfg.providerSupported) {
    missingConfiguration.push(
      `Unsupported MEDGEMMA_PROVIDER "${cfg.providerType}". Use one of: ${SUPPORTED_PROVIDER_LIST.join(', ')}.`
    );
  }
  if (!cfg.apiUrl) {
    if (cfg.providerType === MEDGEMMA_PROVIDERS.VERTEX_AI) {
      missingConfiguration.push(
        'Set MEDGEMMA_VERTEX_ENDPOINT_URL (or MEDGEMMA_VERTEX_PROJECT_ID, MEDGEMMA_VERTEX_LOCATION, MEDGEMMA_VERTEX_ENDPOINT_ID) and MEDGEMMA_VERTEX_ACCESS_TOKEN.'
      );
    } else if (cfg.providerType === MEDGEMMA_PROVIDERS.HUGGINGFACE) {
      missingConfiguration.push(
        'Set MEDGEMMA_HF_ENDPOINT_URL (or MEDGEMMA_API_URL) and MEDGEMMA_HF_API_TOKEN for Hugging Face / local MedGemma inference.'
      );
    } else {
      missingConfiguration.push(
        'Set MEDGEMMA_API_URL and MEDGEMMA_API_KEY (or select MEDGEMMA_PROVIDER=huggingface|vertex_ai).'
      );
    }
  }

  let endpointHost = null;
  let endpointValid = false;
  if (cfg.apiUrl) {
    try {
      const parsed = validateProviderUrl(cfg.apiUrl);
      endpointHost = parsed.host;
      endpointValid = true;
    } catch (err) {
      missingConfiguration.push(err.message);
    }
  }

  const configured = Boolean(cfg.providerSupported && cfg.apiUrl && endpointValid);

  return {
    configured,
    status: configured ? 'READY' : 'MODEL_NOT_CONFIGURED',
    statusLabel: configured ? 'MedGemma Endpoint Configured' : 'MODEL NOT CONFIGURED',
    providerType: cfg.providerType,
    model: cfg.model,
    targetModel: DEFAULT_MEDGEMMA_MODEL,
    endpointConfigured: Boolean(cfg.apiUrl),
    endpointHost,
    hasCredentials: cfg.hasCredentials,
    timeoutMs: cfg.timeoutMs,
    maxRetries: cfg.maxRetries,
    supportedProviders: [
      {
        id: MEDGEMMA_PROVIDERS.HUGGINGFACE,
        label: 'Hugging Face / Local OpenAI-Compatible (vLLM / TGI / HF Inference)',
        envVars: ['MEDGEMMA_PROVIDER=huggingface', 'MEDGEMMA_HF_ENDPOINT_URL', 'MEDGEMMA_HF_API_TOKEN', 'MEDGEMMA_MODEL'],
      },
      {
        id: MEDGEMMA_PROVIDERS.VERTEX_AI,
        label: 'Google Cloud Vertex AI Model Garden',
        envVars: [
          'MEDGEMMA_PROVIDER=vertex_ai',
          'MEDGEMMA_VERTEX_ENDPOINT_URL (or PROJECT_ID + LOCATION + ENDPOINT_ID)',
          'MEDGEMMA_VERTEX_ACCESS_TOKEN',
          'MEDGEMMA_MODEL',
        ],
      },
      {
        id: MEDGEMMA_PROVIDERS.EXTERNAL,
        label: 'External MedGemma-Compatible HTTPS Endpoint',
        envVars: ['MEDGEMMA_PROVIDER=external', 'MEDGEMMA_API_URL', 'MEDGEMMA_API_KEY', 'MEDGEMMA_MODEL'],
      },
    ],
    missingConfiguration,
  };
}

export function validateProviderUrl(apiUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(apiUrl);
  } catch {
    throw new MedGemmaProviderError('MEDGEMMA_INVALID_URL', 'MedGemma endpoint URL is not a valid URL.');
  }
  const isProd = (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';
  const allowedProtocols = isProd ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsedUrl.protocol)) {
    throw new MedGemmaProviderError(
      'MEDGEMMA_INVALID_URL',
      `MedGemma endpoint protocol "${parsedUrl.protocol}" is not permitted.`
    );
  }
  if (isProd && isDisallowedProductionHost(parsedUrl.hostname)) {
    throw new MedGemmaProviderError(
      'MEDGEMMA_INVALID_URL',
      'MedGemma endpoint must not target loopback, link-local metadata, or unapproved private hosts in production.'
    );
  }
  return parsedUrl;
}

export function buildMedGemmaRequest({ sanitizedQuestion, sanitizedContext, model }) {
  const systemPrompt = [
    'You are a clinical decision-support assistant (MedGemma) assisting licensed healthcare professionals.',
    'STRICT SAFETY RULES:',
    '1. Never issue a confirmed diagnosis, guaranteed cure, or autonomous prescription order.',
    '2. Base every statement strictly on the provided clinical context and established medical knowledge; never invent labs, imaging, or biopsy findings not present in the input.',
    '3. Explicitly state uncertainty whenever context is incomplete.',
    '4. Respond ONLY with a single valid JSON object matching this exact schema:',
    JSON.stringify({
      summary: 'Concise clinician-facing advisory summary',
      category: ALLOWED_CLINICAL_AI_CATEGORIES.join(' | '),
      confidenceLevel: ALLOWED_CONFIDENCE_LEVELS.join(' | '),
      uncertaintyIndicators: ['List missing context or uncertainty factors'],
      evidencePoints: ['Key clinical facts grounded in the submitted input'],
      cautions: ['Relevant clinical cautions or red flags to verify'],
      requiresHumanReview: true,
    }),
  ].join('\n');

  const userPayload = {
    question: sanitizedQuestion,
    clinicalContext: {
      currentMedicines: sanitizedContext.currentMedicines || [],
      knownAllergies: sanitizedContext.knownAllergies || [],
      diagnosisText: sanitizedContext.diagnosisText || null,
    },
  };

  return {
    model,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(userPayload) },
    ],
  };
}

/**
 * Formats an outbound HTTP request payload tailored to the active MedGemma
 * deployment adapter (Hugging Face / OpenAI-compatible, Vertex AI Model Garden
 * `:predict`, or external compatible endpoint).
 */
export function buildProviderHttpPayload({ providerType, apiUrl, model, systemPrompt, userPayload }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: JSON.stringify(userPayload) },
  ];

  const isVertexPredict =
    providerType === MEDGEMMA_PROVIDERS.VERTEX_AI &&
    String(apiUrl || '').toLowerCase().includes(':predict');

  if (isVertexPredict) {
    return {
      instances: [
        {
          '@requestFormat': 'chatCompletions',
          messages,
          temperature: 0.1,
          max_tokens: 1400,
        },
      ],
      parameters: {
        temperature: 0.1,
        maxOutputTokens: 1400,
      },
    };
  }

  return {
    model,
    temperature: 0.1,
    max_tokens: 1400,
    response_format: { type: 'json_object' },
    messages,
  };
}

function extractJsonString(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  // If a model wraps JSON in brief prose, locate the outermost JSON object cleanly
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1).trim();
  }
  return trimmed;
}

function parseJsonPayloadOrThrow(content, errorMessage) {
  if (typeof content === 'object' && content !== null && !Array.isArray(content)) {
    return content;
  }
  if (typeof content !== 'string' || !content.trim()) {
    throw new MedGemmaProviderError('MEDGEMMA_MALFORMED_JSON', errorMessage);
  }
  try {
    const obj = JSON.parse(extractJsonString(content));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('Expected JSON object');
    }
    return obj;
  } catch {
    throw new MedGemmaProviderError('MEDGEMMA_MALFORMED_JSON', errorMessage);
  }
}

/**
 * Parses responses from:
 *  - OpenAI-compatible chat completions `{ choices: [{ message: { content } }] }`
 *  - Google Cloud Vertex AI Model Garden `{ predictions: [...] }`
 *  - Hugging Face TGI / Inference `[{ generated_text: ... }]`
 *  - Direct structured JSON objects
 */
export function parseMedGemmaHttpBody(rawBodyText) {
  if (typeof rawBodyText !== 'string' || !rawBodyText.trim()) {
    throw new MedGemmaProviderError(
      'MEDGEMMA_MALFORMED_JSON',
      'MedGemma endpoint returned an empty response body.'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBodyText);
  } catch {
    throw new MedGemmaProviderError(
      'MEDGEMMA_MALFORMED_JSON',
      'MedGemma endpoint returned malformed JSON.'
    );
  }

  // 1. OpenAI-compatible chat completions envelope (HF Inference / vLLM / Vertex OpenAI-compat / External)
  if (Array.isArray(parsed?.choices) && parsed.choices.length > 0) {
    const content = parsed.choices[0]?.message?.content;
    return parseJsonPayloadOrThrow(
      content,
      'MedGemma completion choice did not include valid JSON message content.'
    );
  }

  // 2. Google Cloud Vertex AI Model Garden `:predict` envelope
  if (Array.isArray(parsed?.predictions) && parsed.predictions.length > 0) {
    const first = parsed.predictions[0];
    if (Array.isArray(first?.choices) && first.choices.length > 0) {
      return parseJsonPayloadOrThrow(
        first.choices[0]?.message?.content,
        'Vertex AI MedGemma prediction choice did not include valid JSON content.'
      );
    }
    const candidateText =
      typeof first === 'string'
        ? first
        : first?.content ?? first?.generated_text ?? first?.output ?? first;
    return parseJsonPayloadOrThrow(
      candidateText,
      'Vertex AI MedGemma prediction was not valid structured JSON.'
    );
  }

  // 3. Hugging Face text-generation array envelope `[{ generated_text }]`
  if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.generated_text !== undefined) {
    return parseJsonPayloadOrThrow(
      parsed[0].generated_text,
      'Hugging Face MedGemma generated_text was not valid structured JSON.'
    );
  }

  // 4. Direct structured JSON endpoint
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed;
  }

  throw new MedGemmaProviderError(
    'MEDGEMMA_MALFORMED_JSON',
    'MedGemma response did not match an expected JSON structure.'
  );
}

function buildCombinedSignal(timeoutMs, callerSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, callerSignal]);
  }
  return callerSignal.aborted ? callerSignal : timeoutSignal;
}

async function sleepWithAbort(ms, signal) {
  if (signal?.aborted) {
    throw new MedGemmaProviderError('MEDGEMMA_ABORTED', 'Request was cancelled by caller.');
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new MedGemmaProviderError('MEDGEMMA_ABORTED', 'Request was cancelled by caller.'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Invokes the configured MedGemma provider with strict URL/SSRF validation,
 * timeout, caller cancellation, and controlled bounded retries for transient
 * upstream failures. Throws `MODEL_NOT_CONFIGURED` immediately if unconfigured.
 */
export async function invokeMedGemmaEndpoint({
  systemPrompt,
  userPayload,
  overrides = {},
  signal = null,
}) {
  const cfg = resolveMedGemmaProviderConfig(overrides);

  if (!cfg.providerSupported) {
    throw new MedGemmaProviderError(
      'MODEL_NOT_CONFIGURED',
      `Unsupported MedGemma provider "${cfg.providerType}".`
    );
  }

  if (!cfg.apiUrl) {
    throw new MedGemmaProviderError(
      'MODEL_NOT_CONFIGURED',
      'MedGemma inference endpoint is not configured.'
    );
  }

  validateProviderUrl(cfg.apiUrl);

  const requestBody = buildProviderHttpPayload({
    providerType: cfg.providerType,
    apiUrl: cfg.apiUrl,
    model: cfg.model,
    systemPrompt,
    userPayload,
  });

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const fetchImpl = overrides.fetchImpl || globalThis.fetch;
  const maxAttempts = cfg.maxRetries + 1;
  const startedAt = Date.now();
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw new MedGemmaProviderError('MEDGEMMA_ABORTED', 'Request was cancelled by caller.');
    }

    let response;
    try {
      response = await fetchImpl(cfg.apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: buildCombinedSignal(cfg.timeoutMs, signal),
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new MedGemmaProviderError('MEDGEMMA_ABORTED', 'Request was cancelled by caller.');
      }
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        lastError = new MedGemmaProviderError(
          'MEDGEMMA_TIMEOUT',
          `MedGemma inference request timed out after ${cfg.timeoutMs}ms.`
        );
      } else {
        lastError = new MedGemmaProviderError(
          'MEDGEMMA_UNAVAILABLE',
          'MedGemma inference service is unreachable.'
        );
      }

      if (attempt < maxAttempts) {
        await sleepWithAbort(cfg.retryBaseDelayMs * attempt, signal);
        continue;
      }
      throw lastError;
    }

    if (!response.ok) {
      lastError = new MedGemmaProviderError(
        'MEDGEMMA_HTTP_ERROR',
        `MedGemma endpoint responded with HTTP ${response.status}.`,
        { httpStatus: response.status }
      );
      if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < maxAttempts) {
        await sleepWithAbort(cfg.retryBaseDelayMs * attempt, signal);
        continue;
      }
      throw lastError;
    }

    const rawText = await response.text();
    const parsed = parseMedGemmaHttpBody(rawText);
    return {
      parsed,
      providerType: cfg.providerType,
      model: cfg.model,
      attempts: attempt,
      latencyMs: Date.now() - startedAt,
    };
  }

  throw lastError || new MedGemmaProviderError('MEDGEMMA_UNAVAILABLE', 'MedGemma inference failed.');
}

/**
 * Creates a ClinicalAssistantProvider adapter backed by MedGemma.
 * Preserves exact contract required by clinicalAssistant.service.js and existing tests.
 */
export function createMedGemmaProvider(overrides = {}) {
  return {
    name: 'medgemma',
    async ask({ question, context = {} }) {
      const cfg = getMedGemmaConfig(overrides);

      if (!cfg.apiUrl) {
        throw new MedGemmaProviderError(
          'MEDGEMMA_NOT_CONFIGURED',
          'MEDGEMMA_API_URL is not configured.'
        );
      }

      validateProviderUrl(cfg.apiUrl);

      // 1. De-identify patient PII/PHI before constructing the outbound request
      const deid = deidentifyClinicalInput({ question, context });

      const requestBody = buildMedGemmaRequest({
        sanitizedQuestion: deid.sanitizedQuestion,
        sanitizedContext: deid.sanitizedContext,
        model: cfg.model,
      });

      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }

      // 2. Call MedGemma inference endpoint with strict timeout
      const fetchImpl = overrides.fetchImpl || globalThis.fetch;
      let response;
      try {
        response = await fetchImpl(cfg.apiUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
      } catch (err) {
        if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
          throw new MedGemmaProviderError(
            'MEDGEMMA_TIMEOUT',
            `MedGemma inference request timed out after ${cfg.timeoutMs}ms.`
          );
        }
        throw new MedGemmaProviderError(
          'MEDGEMMA_UNAVAILABLE',
          'MedGemma inference service is unreachable.'
        );
      }

      if (!response.ok) {
        throw new MedGemmaProviderError(
          'MEDGEMMA_HTTP_ERROR',
          `MedGemma endpoint responded with HTTP ${response.status}.`
        );
      }

      const rawText = await response.text();
      const candidate = parseMedGemmaHttpBody(rawText);

      // 3. Validate structured schema, uncertainty rules, and clinical safety guardrails
      const check = validateClinicalAiOutput(candidate, {
        sanitizedQuestion: deid.sanitizedQuestion,
        sanitizedContext: deid.sanitizedContext,
      });

      if (!check.ok) {
        throw new MedGemmaProviderError(check.code, check.reason, {
          violations: check.violations,
        });
      }

      const structured = check.validated;
      const answerLines = [structured.summary];
      if (structured.cautions.length > 0) {
        answerLines.push(`Cautions: ${structured.cautions.join('; ')}`);
      }
      if (structured.uncertaintyIndicators.length > 0) {
        answerLines.push(`Uncertainty: ${structured.uncertaintyIndicators.join('; ')}`);
      }
      answerLines.push(MANDATORY_CLINICAL_AI_DISCLAIMER);

      return {
        answer: answerLines.join('\n\n'),
        groundingRefs: [
          { type: 'medgemma_model', model: cfg.model },
          { type: 'category', value: structured.category },
          { type: 'confidenceLevel', value: structured.confidenceLevel },
          { type: 'requiresHumanReview', value: true },
        ],
        structuredAssessment: structured,
        safetyFlags: check.safetyFlags,
        deidentification: {
          redactedCategories: deid.redactedCategories,
          redactionCount: deid.redactionCount,
        },
        model: cfg.model,
        requiresHumanReview: true,
        verificationStatus: 'unverified_suggestion',
        disclaimer: MANDATORY_CLINICAL_AI_DISCLAIMER,
      };
    },
  };
}
