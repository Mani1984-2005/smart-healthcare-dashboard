import rateLimit from 'express-rate-limit';

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function createRateLimiter({ windowMs = 15 * 60 * 1000, max, message, skip }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: true,
    legacyHeaders: false,
    ...(typeof skip === 'function' ? { skip } : {}),
    handler: (req, res) => {
      const retryAfterSec = Math.max(1, Math.ceil(windowMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: message || 'Too many requests. Please retry later.',
          ...(req.requestId ? { requestId: req.requestId } : {}),
        },
      });
    },
  });
}

export const apiLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_API_MAX, 300),
  message: 'Too many requests. Please retry later.',
  // Exempt Kubernetes liveness/readiness probes so node-IP probe traffic
  // never triggers 429; /api/health/metrics and all clinical routes remain limited.
  skip: (req) => req.path === '/health/live' || req.path === '/health/ready',
});

export const authLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_AUTH_MAX, 40),
  message: 'Too many authentication attempts. Please retry later.',
});

export const biometricVerifyLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_BIOMETRIC_MAX, 10),
  message: 'Too many biometric verification attempts. Please retry later.',
});

export const uploadLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_MAX, 30),
  message: 'Too many document upload attempts. Please retry later.',
});

export const exportLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_EXPORT_MAX, 20),
  message: 'Too many export requests. Please retry later.',
});

export const searchLimiter = createRateLimiter({
  max: parsePositiveInt(process.env.RATE_LIMIT_SEARCH_MAX, 60),
  message: 'Too many search requests. Please retry later.',
});
