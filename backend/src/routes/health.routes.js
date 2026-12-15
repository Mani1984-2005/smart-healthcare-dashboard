import { Router } from 'express';
import pool, { checkDbConnection } from '../config/db.js';
import { env } from '../config/env.js';
import { authEnv } from '../config/authEnv.js';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/authorize.js';
import { ROLES } from '../config/roles.js';
import { getOperationalMetrics } from '../middleware/requestContext.js';
import { getMedGemmaConfig } from '../services/medgemmaProvider.service.js';
import { getRevocationStats } from '../services/tokenRevocation.service.js';

const router = Router();

function getPoolMetrics() {
  return {
    totalCount: pool.totalCount ?? 0,
    idleCount: pool.idleCount ?? 0,
    waitingCount: pool.waitingCount ?? 0,
  };
}

/**
 * GET /api/health — Backward-compatible health summary.
 */
router.get('/', async (req, res) => {
  let dbStatus = 'unknown';
  try {
    await checkDbConnection();
    dbStatus = 'connected';
  } catch {
    dbStatus = 'disconnected';
  }

  res.json({
    success: true,
    service: 'medicare-pro-backend',
    status: 'ok',
    database: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /api/health/live — Kubernetes/Docker liveness probe.
 * Confirms the Node.js event loop is responsive without touching downstream services.
 */
router.get('/live', (req, res) => {
  const mem = process.memoryUsage();
  res.json({
    success: true,
    status: 'alive',
    uptimeSeconds: Math.round(process.uptime()),
    memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /api/health/ready — Readiness probe for load balancers & orchestrators.
 * Returns 200 when PostgreSQL is reachable and 503 when unavailable.
 * Exposes non-sensitive dependency readiness (DB, Auth mode, OCR engine, Clinical AI).
 */
router.get('/ready', async (req, res) => {
  let dbReady = false;
  try {
    await checkDbConnection();
    dbReady = true;
  } catch {
    dbReady = false;
  }

  const medgemma = getMedGemmaConfig();
  const activeAiProvider = (process.env.CLINICAL_ASSISTANT_PROVIDER || 'rule-based').trim().toLowerCase();

  const statusCode = dbReady ? 200 : 503;
  res.status(statusCode).json({
    success: dbReady,
    status: dbReady ? 'ready' : 'degraded',
    checks: {
      database: {
        status: dbReady ? 'connected' : 'disconnected',
        pool: getPoolMetrics(),
      },
      authentication: {
        enabled: authEnv.authEnabled,
        oidcConfigured: Boolean(authEnv.keycloak.jwksUri),
      },
      ocr: {
        engine: env.ocrEngine,
        fallbackToTesseract: env.ocrFallbackToTesseract,
      },
      clinicalAi: {
        activeProvider: activeAiProvider,
        medgemmaConfigured: Boolean(medgemma.apiUrl),
        fallbackProvider: 'rule-based',
      },
    },
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /api/health/metrics — Operational latency & error telemetry (admin-only).
 * Never exposes PHI, credentials, or raw request identifiers.
 */
router.get(
  '/metrics',
  authenticate,
  requireRole(ROLES.ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.PLATFORM_ADMIN),
  async (req, res, next) => {
    try {
      const tokenRevocation = await getRevocationStats();
      res.json({
        success: true,
        data: {
          http: getOperationalMetrics(),
          databasePool: getPoolMetrics(),
          tokenRevocation,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
