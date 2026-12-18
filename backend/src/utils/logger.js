const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function currentLevel() {
  const raw = String(process.env.LOG_LEVEL || '').trim().toLowerCase();
  return LEVELS[raw] ?? LEVELS.info;
}

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|authorization|cookie|apikey|api_key|private_key|credential|ssn|aadhaar|dob|dateofbirth|date_of_birth|phone|email|address|patientname|patient_name)/i;

export function redactSensitiveMeta(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact Bearer tokens or JWT-like strings embedded in freeform values
    return value
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]');
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveMeta(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function format(level, message, meta) {
  const timestamp = new Date().toISOString();
  const safeMessage = redactSensitiveMeta(String(message ?? ''));
  const safeMeta = meta && Object.keys(meta).length ? redactSensitiveMeta(meta) : null;

  if ((process.env.NODE_ENV || 'development') === 'production') {
    return JSON.stringify({
      timestamp,
      level: level.toUpperCase(),
      service: 'medicare-pro-backend',
      message: safeMessage,
      ...(safeMeta ? { meta: safeMeta } : {}),
    });
  }

  const metaStr = safeMeta ? ` ${JSON.stringify(safeMeta)}` : '';
  return `[${timestamp}] [${level.toUpperCase()}] ${safeMessage}${metaStr}`;
}

function log(level, message, meta = {}) {
  if (LEVELS[level] > currentLevel()) return;
  const line = format(level, message, meta);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  error: (msg, meta) => log('error', msg, meta),
  warn: (msg, meta) => log('warn', msg, meta),
  info: (msg, meta) => log('info', msg, meta),
  debug: (msg, meta) => log('debug', msg, meta),
};
