
import dotenv from 'dotenv';

dotenv.config();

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
    return Number(process.env.BACKEND_PORT);
  }

  if (process.env.NODE_ENV === 'production' && process.env.PORT) {
    return Number(process.env.PORT);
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
    host: required('PGHOST', 'localhost'),
    port: Number(process.env.PGPORT || 5432),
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

  isProd: (process.env.NODE_ENV || 'development') === 'production',
};

/**
 * Validates mandatory enterprise security configuration when running in
 * production mode. Returns structured errors/warnings without exposing
 * secret values.
 */
export function validateProductionConfig() {
  const errors = [];
  const warnings = [];
  const isProd = (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';

  if (!isProd) {
    return { ok: true, errors, warnings };
  }

  if ((process.env.AUTH_ENABLED || 'false').trim().toLowerCase() !== 'true') {
    errors.push('AUTH_ENABLED must be set to "true" in production.');
  }
  if (!(process.env.KEYCLOAK_JWKS_URI || '').trim()) {
    errors.push('KEYCLOAK_JWKS_URI must be configured for RS256 OIDC verification in production.');
  }
  if (!process.env.PGPASSWORD || process.env.PGPASSWORD === 'postgres') {
    errors.push('PGPASSWORD must be set to a strong non-default secret in production.');
  }
  const originRaw = (process.env.CLIENT_ORIGIN || '').trim();
  if (!originRaw || originRaw === '*') {
    errors.push('CLIENT_ORIGIN must be configured to an explicit non-wildcard origin in production.');
  }
  if (!(process.env.PRIVATE_STORAGE_DIR || '').trim()) {
    warnings.push('PRIVATE_STORAGE_DIR is using default local directory; mount encrypted persistent storage in production.');
  }

  return { ok: errors.length === 0, errors, warnings };
}
