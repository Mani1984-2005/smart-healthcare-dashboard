// backend/src/controllers/geo.controller.js
//
// Express request handlers for Phase 2 — Geo Intelligence.
// Enforces coordinate, radius, category, and search query validation,
// delegates to modular geospatial services, and returns consistent JSON
// envelopes without ever logging precise user coordinates or exposing patient data.

import { AppError } from '../utils/AppError.js';
import {
  fetchFacilitiesAround,
  geocodeLocationQuery,
  validateSearchQuery,
} from '../services/geoFacilities.service.js';
import {
  computeAccessibilityMetrics,
  buildSpatialDensityPayload,
} from '../services/geoAccessibility.service.js';
import { buildRadiusGeoJson } from '../services/geoDistance.service.js';

function parseDemoFlag(val) {
  return val === 'true' || val === '1' || val === true;
}

function handleGeoServiceError(err, next) {
  if (err instanceof AppError) return next(err);
  if (err?.statusCode === 400) {
    return next(new AppError(err.message, 400, err.code || 'BAD_REQUEST'));
  }
  return next(err);
}

/**
 * GET /api/geo/facilities
 * Query: lat, lng, radiusKm?, category?, q?, limit?, demo?
 */
export async function getGeoFacilities(req, res, next) {
  try {
    const result = await fetchFacilitiesAround({
      lat: req.query.lat,
      lng: req.query.lng,
      radiusKm: req.query.radiusKm,
      category: req.query.category,
      query: req.query.q,
      limit: req.query.limit,
      demoMode: parseDemoFlag(req.query.demo),
    });

    const searchBoundaryGeoJson = buildRadiusGeoJson(
      result.origin.latitude,
      result.origin.longitude,
      result.radiusKm
    );

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        searchBoundaryGeoJson,
      },
    });
  } catch (err) {
    return handleGeoServiceError(err, next);
  }
}

/**
 * GET /api/geo/nearby
 * Returns healthcare facilities within radiusKm sorted strictly by ascending
 * straight-line Haversine distance.
 */
export async function getNearbyFacilities(req, res, next) {
  try {
    const result = await fetchFacilitiesAround({
      lat: req.query.lat,
      lng: req.query.lng,
      radiusKm: req.query.radiusKm,
      category: req.query.category,
      query: req.query.q,
      limit: req.query.limit || 100,
      demoMode: parseDemoFlag(req.query.demo),
    });

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        sortedBy: 'straight_line_distance_asc',
      },
    });
  } catch (err) {
    return handleGeoServiceError(err, next);
  }
}

/**
 * GET /api/geo/search
 * Supports two modes:
 * - mode=geocode&q=<place name>: Manual place geocoding via Nominatim.
 * - default (with lat, lng, q): Facility name/specialty search within radius.
 */
export async function searchGeo(req, res, next) {
  try {
    const mode = String(req.query.mode || 'facility').toLowerCase();

    if (mode === 'geocode') {
      const geoResult = await geocodeLocationQuery(req.query.q);
      return res.status(200).json({
        success: true,
        data: geoResult,
      });
    }

    const qCheck = validateSearchQuery(req.query.q, { required: true });
    if (!qCheck.ok) {
      throw new AppError(qCheck.error, 400, 'INVALID_QUERY');
    }

    const result = await fetchFacilitiesAround({
      lat: req.query.lat,
      lng: req.query.lng,
      radiusKm: req.query.radiusKm || 10,
      category: req.query.category,
      query: qCheck.query,
      limit: req.query.limit || 100,
      demoMode: parseDemoFlag(req.query.demo),
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return handleGeoServiceError(err, next);
  }
}

/**
 * GET /api/geo/accessibility
 * Returns defensible geographic accessibility metrics computed from facilities
 * within radiusKm (straight-line distance, density per km², category counts,
 * preliminary coverage indicator, and explicit methodology & limitations).
 */
export async function getGeoAccessibility(req, res, next) {
  try {
    const facilityData = await fetchFacilitiesAround({
      lat: req.query.lat,
      lng: req.query.lng,
      radiusKm: req.query.radiusKm,
      category: req.query.category || 'all',
      query: req.query.q,
      limit: 400,
      demoMode: parseDemoFlag(req.query.demo),
    });

    const metrics = computeAccessibilityMetrics({
      facilities: facilityData.facilities,
      origin: facilityData.origin,
      radiusKm: facilityData.radiusKm,
      isSyntheticDemo: facilityData.isSyntheticDemo,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...metrics,
        dataSource: facilityData.dataSource,
        providerStatus: facilityData.providerStatus,
        providerWarning: facilityData.providerWarning,
        attribution: facilityData.attribution,
      },
    });
  } catch (err) {
    return handleGeoServiceError(err, next);
  }
}

/**
 * GET /api/geo/density
 * Returns heatmap points, spatial grid cells with honest facility counts for
 * deck.gl HexagonLayer / HeatmapLayer / ColumnLayer, and a valid GeoJSON
 * radius boundary for GeoJsonLayer.
 */
export async function getGeoDensity(req, res, next) {
  try {
    const facilityData = await fetchFacilitiesAround({
      lat: req.query.lat,
      lng: req.query.lng,
      radiusKm: req.query.radiusKm,
      category: req.query.category || 'all',
      query: req.query.q,
      limit: 400,
      demoMode: parseDemoFlag(req.query.demo),
    });

    const density = buildSpatialDensityPayload({
      facilities: facilityData.facilities,
      origin: facilityData.origin,
      radiusKm: facilityData.radiusKm,
      isSyntheticDemo: facilityData.isSyntheticDemo,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...density,
        dataSource: facilityData.dataSource,
        providerStatus: facilityData.providerStatus,
        providerWarning: facilityData.providerWarning,
        attribution: facilityData.attribution,
      },
    });
  } catch (err) {
    return handleGeoServiceError(err, next);
  }
}
