import crypto from 'crypto';
import { env } from '../config/env.js';
import { getOcrConcurrencyStats } from '../services/ocr.service.js';
import { logger } from '../utils/logger.js';

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const UUID_SEGMENT_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const metrics = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  totalErrors5xx: 0,
  totalErrors4xx: 0,
  byRouteGroup: new Map(),
};

function normalizeRouteGroup(rawPath) {
  const pathOnly = String(rawPath || '/').split('?')[0].replace(UUID_SEGMENT_RE, ':id');
  const parts = pathOnly.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[0] === 'api') {
    return `/api/${parts[1]}`;
  }
  return pathOnly || '/';
}

function recordMetric(routeGroup, statusCode, durationMs) {
  metrics.totalRequests += 1;
  if (statusCode >= 500) metrics.totalErrors5xx += 1;
  else if (statusCode >= 400) metrics.totalErrors4xx += 1;

  let entry = metrics.byRouteGroup.get(routeGroup);
  if (!entry) {
    entry = { count: 0, errors5xx: 0, totalMs: 0, maxMs: 0, recentSamples: [] };
    metrics.byRouteGroup.set(routeGroup, entry);
  }
  entry.count += 1;
  if (statusCode >= 500) entry.errors5xx += 1;
  entry.totalMs += durationMs;
  if (durationMs > entry.maxMs) entry.maxMs = durationMs;
  entry.recentSamples.push(durationMs);
  if (entry.recentSamples.length > 200) {
    entry.recentSamples.shift();
  }
}

export function getOperationalMetrics() {
  const routes = {};
  for (const [group, entry] of metrics.byRouteGroup.entries()) {
    const sorted = [...entry.recentSamples].sort((a, b) => a - b);
    const p95Idx = sorted.length ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
    routes[group] = {
      count: entry.count,
      errors5xx: entry.errors5xx,
      avgMs: entry.count ? Number((entry.totalMs / entry.count).toFixed(2)) : 0,
      p95Ms: sorted.length ? Number(sorted[p95Idx].toFixed(2)) : 0,
      maxMs: Number(entry.maxMs.toFixed(2)),
    };
  }
  return {
    startedAt: metrics.startedAt,
    uptimeSeconds: Math.round(process.uptime()),
    totalRequests: metrics.totalRequests,
    totalErrors4xx: metrics.totalErrors4xx,
    totalErrors5xx: metrics.totalErrors5xx,
    ocrConcurrency: getOcrConcurrencyStats(),
    routes,
  };
}

/**
 * Attaches a validated correlation ID (`X-Request-Id`), records sanitized
 * latency metrics per route group, and enforces a server-side request timeout.
 */
export function requestContextMiddleware(req, res, next) {
  const incoming = typeof req.headers['x-request-id'] === 'string'
    ? req.headers['x-request-id'].trim()
    : '';
  const requestId = SAFE_REQUEST_ID_RE.test(incoming) ? incoming : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startHr = process.hrtime.bigint();
  const isLongOcrRoute =
    req.originalUrl.startsWith('/api/prescription-uploads') ||
    req.originalUrl.startsWith('/api/prescriptions/upload');
  const timeoutMs = isLongOcrRoute
    ? env.ocrRouteTimeoutMs
    : env.requestTimeoutMs;

  const abortController = new AbortController();
  req.abortController = abortController;
  // Use `req.requestSignal` (not `req.signal`) to avoid colliding with
  // Node.js v24's built-in read-only `IncomingMessage.prototype.signal`,
  // which reflects the request body stream rather than response lifecycle.
  req.requestSignal = abortController.signal;

  const abortRequest = (reason) => {
    if (!abortController.signal.aborted) {
      const err = reason instanceof Error ? reason : new Error(String(reason || 'REQUEST_ABORTED'));
      err.name = 'AbortError';
      abortController.abort(err);
    }
  };

  let timedOut = false;
  // Guard against double-response / write-after-timeout: once the timeout
  // response has been issued, late handler writes are ignored. Downstream
  // services receive `req.signal` for cooperative / HTTP / Ghostscript abort.
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);
  res.json = (...args) => {
    if (timedOut || req.timedOut || res.headersSent) return res;
    return originalJson(...args);
  };
  res.send = (...args) => {
    if (timedOut || req.timedOut || res.headersSent) return res;
    return originalSend(...args);
  };

  const timer = setTimeout(() => {
    if (res.headersSent || res.writableEnded) return;
    req.timedOut = true;
    res.locals.timedOut = true;
    abortRequest(new Error('REQUEST_TIMEOUT'));
    logger.warn('HTTP request timed out', {
      requestId,
      method: req.method,
      path: normalizeRouteGroup(req.originalUrl),
      timeoutMs,
    });
    res.status(504);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    // Use the original send with a serialized string: res.json internally calls
    // this.send(), which is guarded and would drop the timeout response itself.
    originalSend(
      JSON.stringify({
        success: false,
        error: {
          code: 'GATEWAY_TIMEOUT',
          message: 'The request timed out before the server could complete processing.',
          requestId,
        },
      })
    );
    timedOut = true;
  }, timeoutMs);
  timer.unref?.();

  res.on('finish', () => {
    clearTimeout(timer);
    if (timedOut) return;
    const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
    recordMetric(normalizeRouteGroup(req.originalUrl), res.statusCode, durationMs);
  });

  res.on('close', () => {
    clearTimeout(timer);
    if (!res.writableEnded) {
      abortRequest(new Error('CLIENT_DISCONNECT'));
      logger.warn('HTTP client disconnected before response completed', {
        requestId,
        method: req.method,
        path: normalizeRouteGroup(req.originalUrl),
      });
    }
  });

  next();
}
