// backend/src/routes/medgemma.routes.js
//
// Phase 3 MedGemma Clinical Intelligence API routes.
// Protected by existing authentication, least-privilege RBAC, UUID validation,
// and dedicated per-endpoint rate limiting.

import express from 'express';
import rateLimit from 'express-rate-limit';

import { authenticate } from '../middleware/auth.js';
import { requireAnyPermission } from '../middleware/authorize.js';
import { validateUuidParam } from '../middleware/validate.js';
import { PERMISSIONS } from '../config/roles.js';
import * as ctrl from '../controllers/medgemma.controller.js';

const router = express.Router();

const medgemmaInferenceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 45,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many MedGemma clinical intelligence requests. Please retry shortly.',
    },
  },
});

const CLINICAL_AI_ENTRY_PERMISSIONS = [
  PERMISSIONS.CLINICAL_ASSISTANT_USE,
  PERMISSIONS.PHARMACY_DISPENSE,
  PERMISSIONS.LAB_WRITE,
  PERMISSIONS.PRESCRIPTION_READ,
];

const OCR_INTERPRETATION_PERMISSIONS = [
  PERMISSIONS.CLINICAL_ASSISTANT_USE,
  PERMISSIONS.PHARMACY_DISPENSE,
];

// All MedGemma routes require authenticated identity
router.use(authenticate);

// Model health, provider readiness, and role capability discovery
router.get(
  '/status',
  requireAnyPermission(...CLINICAL_AI_ENTRY_PERMISSIONS),
  ctrl.getStatus
);

// Verified curated clinical references + local deterministic drug safety check
router.get(
  '/evidence',
  requireAnyPermission(...CLINICAL_AI_ENTRY_PERMISSIONS),
  ctrl.lookupEvidence
);

// Primary clinical Q&A, medication safety, patient history summary
router.post(
  '/query',
  medgemmaInferenceLimiter,
  requireAnyPermission(...CLINICAL_AI_ENTRY_PERMISSIONS),
  ctrl.queryMedGemma
);

// Medical report / laboratory report / prescription text analysis
router.post(
  '/analyze-document',
  medgemmaInferenceLimiter,
  requireAnyPermission(
    PERMISSIONS.CLINICAL_ASSISTANT_USE,
    PERMISSIONS.PHARMACY_DISPENSE,
    PERMISSIONS.LAB_WRITE
  ),
  ctrl.analyzeDocument
);

// Read-only integration with existing Prescription OCR upload workflow
router.post(
  '/analyze-ocr/:uploadId',
  medgemmaInferenceLimiter,
  requireAnyPermission(...OCR_INTERPRETATION_PERMISSIONS),
  validateUuidParam('uploadId'),
  ctrl.analyzeOcrUpload
);

export default router;
