
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../../..');
export const ROOT_ENV_PATH = path.join(REPO_ROOT, '.env');

let rootEnvLoaded = false;

/**
 * Deterministically loads the repository-root `.env` file once regardless of
 * `process.cwd()`, while preserving any explicit shell environment overrides.
 */
export function loadRootEnv() {
  if (rootEnvLoaded) return;
  rootEnvLoaded = true;
  if (fs.existsSync(ROOT_ENV_PATH)) {
    dotenv.config({ path: ROOT_ENV_PATH });
  }
}

loadRootEnv();

export function isProductionEnv() {
  return (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';
}

export function parsePort(rawValue, fallback, varName = 'PORT') {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return fallback;
  }
  const str = String(rawValue).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid ${varName} "${str}": must be an integer between 1 and 65535.`);
  }
  const parsed = Number(str);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid ${varName} "${str}": must be an integer between 1 and 65535.`);
  }
  return parsed;
}

export function resolveRepoPath(targetPath, fallbackRelative) {
  const raw = (targetPath || fallbackRelative).trim();
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(REPO_ROOT, raw);
}

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function required(name, fallback) {
  const value = process.env[name] ?? fallback;

  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function resolveClientOrigin() {
  if (process.env.CLIENT_ORIGIN) {
    const list = process.env.CLIENT_ORIGIN
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return list.length === 1 ? list[0] : list;
  }

  return process.env.NODE_ENV === 'production'
    ? 'http://localhost:8080'
    : [
        'http://localhost:3000',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:5173',
      ];
}

function resolvePort() {
  if (process.env.BACKEND_PORT) {
    return parsePort(process.env.BACKEND_PORT, 5000, 'BACKEND_PORT');
  }

  if (isProductionEnv() && process.env.PORT) {
    return parsePort(process.env.PORT, 5000, 'PORT');
  }

  return 5000;
}

function resolveBoolean(name, fallback = false) {
  const value = process.env[name];

  if (value === undefined) return fallback;

  return value.trim().toLowerCase() === 'true';
}

export const env = {
  port: resolvePort(),
  nodeEnv: process.env.NODE_ENV || 'development',
  clientOrigin: resolveClientOrigin(),

  db: {
    connectionString: (process.env.DATABASE_URL || '').trim() || null,
    host: required('PGHOST', 'localhost'),
    port: parsePort(process.env.PGPORT, 5432, 'PGPORT'),
    user: required('PGUSER', 'postgres'),
    password: required('PGPASSWORD', 'postgres'),
    database: required('PGDATABASE', 'medicare_pro'),
  },

  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  maxFileSizeMb: Number(process.env.MAX_FILE_SIZE_MB || 15),
  ocrLang: process.env.OCR_LANG || 'eng',

  // OCR engine configuration
  // Supported engines: paddleocr and tesseract
  ocrEngine: (process.env.OCR_ENGINE || 'tesseract').trim().toLowerCase(),

  // Local PaddleOCR service
  paddleOcrUrl: (
    process.env.PADDLEOCR_URL || 'http://127.0.0.1:8001'
  ).replace(/\/+$/, ''),

  // PaddleOCR API authentication
  paddleOcrToken: process.env.PADDLEOCR_API_TOKEN || '',

  // Optional Tesseract fallback
  // Disabled by default
  ocrFallbackToTesseract: resolveBoolean(
    'OCR_FALLBACK_TO_TESSERACT',
    false
  ),

  // M5 Option B — Request & OCR timeout alignment and bounded concurrency.
  // Dynamic getters allow tests and runtime env overrides to take effect cleanly.
  get requestTimeoutMs() {
    const raw = Number(process.env.REQUEST_TIMEOUT_MS || 30000);
    return Math.max(2000, Number.isFinite(raw) ? raw : 30000);
  },

  get ocrRouteTimeoutMs() {
    const explicit = process.env.OCR_ROUTE_TIMEOUT_MS;
    if (explicit !== undefined && String(explicit).trim() !== '') {
      const raw = Number(explicit);
      if (Number.isFinite(raw) && raw > 0) {
        return Math.max(10000, raw);
      }
    }
    return Math.max(this.requestTimeoutMs, 90000);
  },

  get paddleOcrTimeoutMs() {
    const routeTimeout = this.ocrRouteTimeoutMs;
    const raw = Number(process.env.PADDLEOCR_TIMEOUT_MS || 80000);
    const requested = Number.isFinite(raw) && raw > 0 ? raw : 80000;
    // Always keep PaddleOCR timeout strictly shorter than the OCR route timeout
    // with >= 5 s headroom for response handling and cleanup.
    const maxAllowed = Math.max(1000, routeTimeout - 5000);
    return Math.min(requested, maxAllowed);
  },

  get maxConcurrentOcr() {
    const raw = Number(process.env.MAX_CONCURRENT_OCR || 2);
    return Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 2);
  },

  get maxOcrQueueWaitMs() {
    const raw = Number(process.env.MAX_OCR_QUEUE_WAIT_MS || 15000);
    return Math.max(100, Number.isFinite(raw) ? Math.floor(raw) : 15000);
  },

  get isProd() {
    return isProductionEnv();
  },
};

/**
 * Validates mandatory enterprise security configuration when running in
 * production mode. Returns structured errors/warnings without exposing
 * secret values.
 */
export function validateProductionConfig() {
  const errors = [];
  const warnings = [];
  const isProd = isProductionEnv();

  for (const [varName, raw] of [
    ['BACKEND_PORT', process.env.BACKEND_PORT],
    ['PORT', process.env.PORT],
    ['PGPORT', process.env.PGPORT],
  ]) {
    if (raw !== undefined && String(raw).trim() !== '') {
      try {
        parsePort(raw, 5000, varName);
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (!isProd) {
    return { ok: errors.length === 0, errors, warnings };
  }

  if ((process.env.DB_MODE || '').trim().toLowerCase() === 'pglite') {
    errors.push('DB_MODE=pglite is prohibited in production.');
  }
  if ((process.env.AUTH_ENABLED || 'false').trim().toLowerCase() !== 'true') {
    errors.push('AUTH_ENABLED must be set to "true" in production.');
  }
  if ((process.env.STRICT_TENANT_ISOLATION || '').trim().toLowerCase() !== 'true') {
    errors.push('STRICT_TENANT_ISOLATION must be set to "true" in production.');
  }
  const jwksUri = (process.env.KEYCLOAK_JWKS_URI || '').trim();
  if (!jwksUri) {
    errors.push('KEYCLOAK_JWKS_URI must be configured for RS256 OIDC verification in production.');
  } else if (!isValidHttpUrl(jwksUri)) {
    errors.push('KEYCLOAK_JWKS_URI must be a valid http(s) URL.');
  }
  const issuer = (process.env.KEYCLOAK_ISSUER || '').trim();
  if (!issuer) {
    errors.push('KEYCLOAK_ISSUER must be configured for OIDC issuer validation in production.');
  } else if (!isValidHttpUrl(issuer)) {
    errors.push('KEYCLOAK_ISSUER must be a valid http(s) URL.');
  }
  const audience = (process.env.KEYCLOAK_AUDIENCE || '').trim();
  if (!audience) {
    errors.push('KEYCLOAK_AUDIENCE must be explicitly configured in production; the default audience is not allowed.');
  }
  if (!process.env.DATABASE_URL && (!process.env.PGPASSWORD || process.env.PGPASSWORD === 'postgres')) {
    errors.push('PGPASSWORD must be set to a strong non-default secret in production.');
  }
  const originRaw = (process.env.CLIENT_ORIGIN || '').trim();
  if (!originRaw || originRaw === '*') {
    errors.push('CLIENT_ORIGIN must be configured to an explicit non-wildcard origin in production.');
  } else {
    const origins = originRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const invalidOrigins = origins.filter((o) => !isValidHttpUrl(o));
    if (invalidOrigins.length) {
      errors.push('CLIENT_ORIGIN contains invalid URL(s); expected explicit http(s) origins.');
    }
  }
  if (!(process.env.PRIVATE_STORAGE_DIR || '').trim()) {
    warnings.push('PRIVATE_STORAGE_DIR is using default local directory; mount encrypted persistent storage in production.');
  }

  return { ok: errors.length === 0, errors, warnings };
}
