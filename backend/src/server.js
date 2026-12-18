import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import path from 'path';

import {
  apiLimiter,
  authLimiter,
  biometricVerifyLimiter,
  uploadLimiter,
  exportLimiter,
  searchLimiter,
} from './middleware/rateLimiters.js';

import { env, validateProductionConfig } from './config/env.js';
import pool, { checkDbConnection } from './config/db.js';
import { UPLOAD_ROOT_DIR } from './middleware/upload.js';
import { requestContextMiddleware } from './middleware/requestContext.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { logger } from './utils/logger.js';

import healthRoutes from './routes/health.routes.js';
import prescriptionRoutes from './routes/prescriptions.routes.js';
import prescriptionUploadsRoutes from './routes/prescriptionUploads.routes.js';
import aiAnalysisRoutes from './routes/aiAnalysis.routes.js';
import searchRoutes from './routes/search.routes.js';
import analyticsRoutes from './routes/analytics.routes.js';
import prescriptionIntegrationRoutes from './routes/prescriptionIntegration.routes.js';
import patientRoutes from './routes/patients.routes.js';
import pharmacyRoutes from './routes/pharmacy.routes.js';
import labReportRoutes from './routes/labReports.routes.js';
import billingRoutes from './routes/billing.routes.js';
import rbacRoutes from './routes/rbac.routes.js';
import scannerRoutes from './routes/scanner.routes.js';
import biometricRoutes from './routes/biometric.routes.js';
import clinicalAssistantRoutes from './routes/clinicalAssistant.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import approvalRoutes from './routes/approval.routes.js';
import versioningRoutes from './routes/versioning.routes.js';
import doctorsRoutes from './routes/doctors.routes.js';
import appointmentsRoutes from './routes/appointments.routes.js';
import geoRoutes from './routes/geo.routes.js';
import medgemmaRoutes from './routes/medgemma.routes.js';
import { bootstrapWorkflow } from './workflowBootstrap.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ---------------------------------------------------------------------
// Global middleware
// ---------------------------------------------------------------------
app.use(requestContextMiddleware);
app.use(
  helmet({
    crossOriginResourcePolicy: false,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts: env.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  })
);
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
const allowedOrigins = new Set(
  (Array.isArray(env.clientOrigin) ? env.clientOrigin : [env.clientOrigin]).filter(Boolean)
);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Content-Disposition'],
  })
);
app.use(compression());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(morgan(env.isProd ? 'combined' : 'dev'));

// Tiered rate limiting on the API surface (enterprise hardening)
app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/biometric/auth/verify', biometricVerifyLimiter);
app.use('/api/search', searchLimiter);
app.use('/api/patients/export', exportLimiter);
app.use('/api/prescriptions/export', exportLimiter);
app.use('/api/prescription-uploads/export', exportLimiter);
app.post('/api/prescription-uploads', uploadLimiter);
app.post('/api/prescriptions/upload', uploadLimiter);

// Uploaded files are NEVER served statically over a public /uploads path.
// Access to prescription documents is enforced via authenticated API endpoints:
//   - GET /api/prescription-uploads/:id/document
//   - GET /api/prescriptions/:id/document

// ---------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------
app.use('/api/health', healthRoutes);
app.use('/api/prescriptions', prescriptionRoutes);
// Isolated PaddleOCR prescription-upload workflow (separate tables + access gate)
app.use('/api/prescription-uploads', prescriptionUploadsRoutes);
app.use('/api/prescriptions', aiAnalysisRoutes);
app.use('/api/prescriptions', prescriptionIntegrationRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/lab-reports', labReportRoutes);
app.use('/api/invoices', billingRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/auth', rbacRoutes);
app.use('/api/rbac', rbacRoutes);
app.use('/api/scanner', scannerRoutes);
app.use('/api/biometric', biometricRoutes);
app.use('/api/clinical-assistant', clinicalAssistantRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/versions', versioningRoutes);
app.use('/api/doctors', doctorsRoutes);
app.use('/api/appointments', appointmentsRoutes);
app.use('/api/geo', geoRoutes);
app.use('/api/medgemma', medgemmaRoutes);

// Bootstrap enterprise approval handlers
bootstrapWorkflow();

app.get('/', (req, res) => {
  res.json({ service: 'Medicare Pro API', version: '3.1.0 (Enterprise Release Candidate)' });
});

// 404 + centralized error handling — must be last
app.use(notFoundHandler);
app.use(errorHandler);

// ---------------------------------------------------------------------
// Boot & Graceful Shutdown
// ---------------------------------------------------------------------
let httpServer = null;
let shuttingDown = false;

async function start() {
  const prodValidation = validateProductionConfig();
  if (prodValidation.warnings.length) {
    prodValidation.warnings.forEach((w) => logger.warn(`Production config warning: ${w}`));
  }
  if (!prodValidation.ok) {
    prodValidation.errors.forEach((e) => logger.error(`Production config error: ${e}`));
    throw new Error(`Invalid production configuration: ${prodValidation.errors.join(' ')}`);
  }

  try {
    await checkDbConnection();
  } catch (err) {
    logger.error('Could not connect to PostgreSQL on startup', { error: err.message });
    logger.warn('Server will still start — fix DB config and run `npm run migrate`.');
  }

  httpServer = app.listen(env.port, () => {
    const reqTimeout = Number(process.env.REQUEST_TIMEOUT_MS || 30000);
    if (Number.isFinite(reqTimeout) && reqTimeout > 0) {
      httpServer.requestTimeout = reqTimeout;
    }
    logger.info(`🚀 Medicare Pro API listening on port ${env.port} [${env.nodeEnv}]`);
    logger.info(`   Legacy upload storage (private, API-gated): ${path.relative(process.cwd(), UPLOAD_ROOT_DIR)}`);
  });
}

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}; starting graceful shutdown...`);

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10000);
  forceTimer.unref?.();

  try {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await pool.end();
    logger.info('Graceful shutdown completed cleanly.');
    process.exit(0);
  } catch (err) {
    logger.error('Error during graceful shutdown', { error: err.message });
    process.exit(1);
  }
}

start().catch((err) => {
  logger.error('Server startup failed', { error: err.message });
  process.exit(1);
});

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason: String(reason) });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { error: err.message, stack: err.stack });
});

export default app;
