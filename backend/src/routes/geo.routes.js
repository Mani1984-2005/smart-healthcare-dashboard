// backend/src/routes/geo.routes.js
//
// Phase 2 — Geo Intelligence API routes mounted at /api/geo.
// Protected with dedicated provider-friendly rate limiting and existing
// MediCare Pro authentication + RBAC middleware.

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { requireAnyPermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import {
  getGeoFacilities,
  getNearbyFacilities,
  searchGeo,
  getGeoAccessibility,
  getGeoDensity,
} from '../controllers/geo.controller.js';

const router = Router();

// Dedicated geospatial rate limiter to respect external OpenStreetMap usage policies
const geoRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 80,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'GEO_RATE_LIMIT_EXCEEDED',
      message: 'Too many Geo Intelligence requests. Please wait briefly before retrying.',
    },
  },
});

const geoAccessGuard = [
  geoRateLimiter,
  authenticate,
  requireAnyPermission(
    PERMISSIONS.PATIENT_READ,
    PERMISSIONS.PRESCRIPTION_READ,
    PERMISSIONS.PHARMACY_DISPENSE,
    PERMISSIONS.CLINICAL_ASSISTANT_USE
  ),
];

router.get('/facilities', ...geoAccessGuard, getGeoFacilities);
router.get('/nearby', ...geoAccessGuard, getNearbyFacilities);
router.get('/search', ...geoAccessGuard, searchGeo);
router.get('/accessibility', ...geoAccessGuard, getGeoAccessibility);
router.get('/density', ...geoAccessGuard, getGeoDensity);

export default router;
