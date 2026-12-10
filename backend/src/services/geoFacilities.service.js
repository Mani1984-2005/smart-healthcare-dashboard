// backend/src/services/geoFacilities.service.js
//
// Healthcare facility discovery service backed by OpenStreetMap Overpass API
// (plus Nominatim geocoding for manual location search).
//
// Clinical & Data Integrity Rules:
// - Never fabricate ratings, bed counts, phone numbers, hours, or emergency
//   capability. Missing OSM fields remain null.
// - Never mix synthetic demonstration records with live OpenStreetMap results.
// - Short-lived bounded in-memory caching + request timeout + graceful
//   degradation when external providers are unavailable.

import {
  validateCoordinates,
  validateRadiusKm,
  haversineDistanceKm,
  filterAndSortByRadius,
  DEFAULT_RADIUS_KM,
} from './geoDistance.service.js';
import { logger } from '../utils/logger.js';

export const FACILITY_CATEGORIES = Object.freeze([
  'all',
  'hospital',
  'clinic',
  'doctors',
  'pharmacy',
  'laboratory',
  'emergency',
]);

export const OSM_ATTRIBUTION =
  'Map and facility data © OpenStreetMap contributors (ODbL). Community-mapped listings may be incomplete or out of date; verify operating status directly with the facility.';

const DEFAULT_OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const DEFAULT_NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const DEFAULT_TIMEOUT_MS = 8500;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 120;
const DEFAULT_USER_AGENT = 'MediCarePro-GeoIntelligence/2.0 (+https://medicarepro.local)';

// Short-lived bounded in-memory cache
const facilityCache = new Map();

// Test hook / injectable fetch implementation (defaults to global fetch)
let fetchImpl = (...args) => globalThis.fetch(...args);

export function setGeoFetchImplementation(fn) {
  fetchImpl = typeof fn === 'function' ? fn : (...args) => globalThis.fetch(...args);
}

export function clearGeoFacilitiesCache() {
  facilityCache.clear();
}

export function getGeoProviderConfig() {
  const timeoutParsed = Number(process.env.GEO_PROVIDER_TIMEOUT_MS);
  const cacheTtlParsed = Number(process.env.GEO_CACHE_TTL_MS);

  return {
    overpassUrl: (process.env.GEO_OVERPASS_URL || DEFAULT_OVERPASS_URL).trim(),
    nominatimUrl: (process.env.GEO_NOMINATIM_URL || DEFAULT_NOMINATIM_URL).trim(),
    timeoutMs:
      Number.isFinite(timeoutParsed) && timeoutParsed >= 500 && timeoutParsed <= 30000
        ? timeoutParsed
        : DEFAULT_TIMEOUT_MS,
    cacheTtlMs:
      Number.isFinite(cacheTtlParsed) && cacheTtlParsed >= 0
        ? cacheTtlParsed
        : DEFAULT_CACHE_TTL_MS,
    userAgent: (process.env.GEO_USER_AGENT || DEFAULT_USER_AGENT).trim(),
  };
}

/**
 * Validates category parameter against the strict allowlist.
 */
export function validateCategory(categoryInput) {
  if (!categoryInput || String(categoryInput).trim() === '') {
    return { ok: true, category: 'all' };
  }
  const normalized = String(categoryInput).trim().toLowerCase();
  if (!FACILITY_CATEGORIES.includes(normalized)) {
    return {
      ok: false,
      error: `Invalid category "${categoryInput}". Allowed: ${FACILITY_CATEGORIES.join(', ')}.`,
    };
  }
  return { ok: true, category: normalized };
}

/**
 * Validates free-text search query (facility name or place search).
 */
export function validateSearchQuery(qInput, { required = false } = {}) {
  const q = qInput === undefined || qInput === null ? '' : String(qInput).trim();
  if (required && q.length < 2) {
    return { ok: false, error: 'Search query ("q") must be at least 2 characters.' };
  }
  if (q.length > 100) {
    return { ok: false, error: 'Search query ("q") must not exceed 100 characters.' };
  }
  // Strip control characters
  const sanitized = q.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return { ok: true, query: sanitized };
}

/**
 * Maps raw OSM tags to a canonical MediCare Pro healthcare category.
 * Returns null if the element is not a supported healthcare facility.
 */
export function classifyOsmCategory(tags = {}) {
  const amenity = String(tags.amenity || '').toLowerCase();
  const healthcare = String(tags.healthcare || '').toLowerCase();
  const emergency = String(tags.emergency || '').toLowerCase();

  // Verifiable emergency-tagged facility takes explicit note, while keeping
  // hospital/clinic distinction accurate.
  if (emergency === 'yes' || emergency === 'ambulance_station' || healthcare === 'emergency') {
    if (amenity === 'hospital' || healthcare === 'hospital') {
      return { category: 'hospital', emergencyVerified: true };
    }
    return { category: 'emergency', emergencyVerified: true };
  }

  if (amenity === 'hospital' || healthcare === 'hospital') {
    return { category: 'hospital', emergencyVerified: emergency === 'yes' };
  }
  if (amenity === 'clinic' || healthcare === 'clinic' || healthcare === 'centre') {
    return { category: 'clinic', emergencyVerified: false };
  }
  if (amenity === 'doctors' || healthcare === 'doctor' || healthcare === 'doctors') {
    return { category: 'doctors', emergencyVerified: false };
  }
  if (amenity === 'pharmacy' || healthcare === 'pharmacy') {
    return { category: 'pharmacy', emergencyVerified: false };
  }
  if (
    healthcare === 'laboratory' ||
    healthcare === 'blood_donation' ||
    healthcare === 'sample_collection' ||
    healthcare === 'diagnostic'
  ) {
    return { category: 'laboratory', emergencyVerified: false };
  }

  return null;
}

function buildAddressFromOsmTags(tags = {}) {
  if (tags['addr:full']) return String(tags['addr:full']).trim();
  const parts = [
    [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ').trim(),
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
    tags['addr:state'],
    tags['addr:postcode'],
  ]
    .map((p) => (p ? String(p).trim() : ''))
    .filter(Boolean);

  return parts.length > 0 ? parts.join(', ') : null;
}

function parsePositiveIntegerOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number.parseInt(String(value).trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Normalizes a single OpenStreetMap Overpass element (node, way, relation)
 * into a MediCare Pro facility record without inventing missing attributes.
 */
export function normalizeOsmElement(el) {
  if (!el || typeof el !== 'object') return null;

  const tags = el.tags && typeof el.tags === 'object' ? el.tags : {};
  const lat = Number(el.lat ?? el.center?.lat);
  const lng = Number(el.lon ?? el.center?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  const classified = classifyOsmCategory(tags);
  if (!classified) return null;

  const rawName = tags.name || tags['name:en'] || tags.official_name || tags.operator || null;
  const displayName = rawName ? String(rawName).trim() : `Unnamed ${classified.category}`;

  const emergencyTag = tags.emergency ? String(tags.emergency).trim().toLowerCase() : null;
  const emergencyCapable =
    emergencyTag === 'yes' || classified.category === 'emergency'
      ? true
      : emergencyTag === 'no'
      ? false
      : null; // Never invent emergency capability when absent

  const address = buildAddressFromOsmTags(tags);
  const phone = tags.phone || tags['contact:phone'] || null;
  const website = tags.website || tags['contact:website'] || null;
  const openingHours = tags.opening_hours || null;
  const beds = parsePositiveIntegerOrNull(tags.beds);
  const operator = tags.operator || null;
  const specialty = tags['healthcare:speciality'] || tags.speciality || null;
  const wheelchair = tags.wheelchair || null;

  const missingFields = [];
  if (!rawName) missingFields.push('name');
  if (!address) missingFields.push('address');
  if (!phone) missingFields.push('phone');
  if (!openingHours) missingFields.push('openingHours');
  if (emergencyCapable === null) missingFields.push('emergencyCapable');
  if (beds === null) missingFields.push('beds');

  return {
    id: `osm-${el.type || 'node'}-${el.id}`,
    osmType: el.type || 'node',
    osmId: el.id ?? null,
    name: displayName,
    hasOfficialName: Boolean(rawName),
    category: classified.category,
    categories:
      emergencyCapable === true && classified.category !== 'emergency'
        ? [classified.category, 'emergency']
        : [classified.category],
    latitude: Math.round(lat * 1e6) / 1e6,
    longitude: Math.round(lng * 1e6) / 1e6,
    address,
    contact: {
      phone: phone ? String(phone).trim() : null,
      website: website ? String(website).trim() : null,
    },
    metadata: {
      operator: operator ? String(operator).trim() : null,
      openingHours: openingHours ? String(openingHours).trim() : null,
      emergencyCapable,
      beds, // Only numeric when explicitly present in OSM tags; otherwise null
      specialty: specialty ? String(specialty).trim() : null,
      wheelchair: wheelchair ? String(wheelchair).trim() : null,
      osmAmenity: tags.amenity || null,
      osmHealthcare: tags.healthcare || null,
    },
    missingFields,
    dataSource: 'openstreetmap_overpass',
    isSyntheticDemo: false,
    verificationStatus: 'unverified_community_osm',
    attribution: '© OpenStreetMap contributors',
  };
}

/**
 * Deduplicates normalized facilities by exact OSM ID or near-identical
 * normalized name + coordinates within ~75 meters (common when both an OSM
 * building polygon and an interior POI node exist for the same clinic).
 */
export function deduplicateFacilities(facilities) {
  const seenIds = new Set();
  const kept = [];

  const normalizeKeyName = (name) =>
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  for (const facility of facilities || []) {
    if (!facility) continue;
    if (facility.id && seenIds.has(facility.id)) continue;

    const normName = normalizeKeyName(facility.name);
    let duplicateIndex = -1;

    for (let i = 0; i < kept.length; i += 1) {
      const existing = kept[i];
      if (existing.category !== facility.category) continue;
      const distKm = haversineDistanceKm(
        existing.latitude,
        existing.longitude,
        facility.latitude,
        facility.longitude
      );
      if (distKm <= 0.075 && normName && normalizeKeyName(existing.name) === normName) {
        duplicateIndex = i;
        break;
      }
    }

    if (duplicateIndex >= 0) {
      // Retain whichever record has fewer missing fields (richer OSM metadata)
      const existingMissing = kept[duplicateIndex].missingFields?.length ?? 99;
      const candidateMissing = facility.missingFields?.length ?? 99;
      if (candidateMissing < existingMissing) {
        kept[duplicateIndex] = facility;
      }
      continue;
    }

    if (facility.id) seenIds.add(facility.id);
    kept.push(facility);
  }

  return kept;
}

/**
 * Builds a bounded Overpass QL query for supported healthcare amenities
 * around (lat, lng) within radiusMeters. No raw user strings are interpolated.
 */
export function buildOverpassQuery(lat, lng, radiusKm) {
  const radiusMeters = Math.round(radiusKm * 1000);
  const safeLat = Number(lat).toFixed(6);
  const safeLng = Number(lng).toFixed(6);

  return `[out:json][timeout:12];
(
  nwr["amenity"~"^(hospital|clinic|doctors|pharmacy)$"](around:${radiusMeters},${safeLat},${safeLng});
  nwr["healthcare"~"^(hospital|clinic|doctor|doctors|pharmacy|laboratory|centre|diagnostic|blood_donation|sample_collection|emergency)$"](around:${radiusMeters},${safeLat},${safeLng});
  nwr["emergency"="ambulance_station"](around:${radiusMeters},${safeLat},${safeLng});
);
out center 400;`;
}

/**
 * Clearly labelled synthetic demonstration dataset generated relative to the
 * requested coordinates ONLY when the external Overpass API is unavailable or
 * when the caller explicitly requests demonstration mode.
 * Never mixed with live OSM records.
 */
export function buildSyntheticDemoFacilities(centerLat, centerLng, radiusKm = 5) {
  const scale = Math.min(radiusKm, 12) / 111.32; // ~degrees per km
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));

  const templates = [
    {
      id: 'demo-hosp-1',
      name: '[DEMO] Metro General Medical Center',
      category: 'hospital',
      dLat: 0.18,
      dLng: 0.14,
      emergencyCapable: true,
      note: 'Synthetic hospital marker for offline UI demonstration.',
    },
    {
      id: 'demo-hosp-2',
      name: '[DEMO] St. Aurelia Regional Hospital',
      category: 'hospital',
      dLat: -0.34,
      dLng: 0.28,
      emergencyCapable: true,
      note: 'Synthetic hospital marker for offline UI demonstration.',
    },
    {
      id: 'demo-clinic-1',
      name: '[DEMO] Harborview Family Clinic',
      category: 'clinic',
      dLat: 0.09,
      dLng: -0.16,
      emergencyCapable: false,
      note: 'Synthetic clinic marker for offline UI demonstration.',
    },
    {
      id: 'demo-clinic-2',
      name: '[DEMO] Northside Outpatient Health Center',
      category: 'clinic',
      dLat: 0.42,
      dLng: -0.22,
      emergencyCapable: false,
      note: 'Synthetic clinic marker for offline UI demonstration.',
    },
    {
      id: 'demo-doc-1',
      name: '[DEMO] Civic Primary Care Physicians',
      category: 'doctors',
      dLat: -0.12,
      dLng: -0.08,
      emergencyCapable: null,
      note: 'Synthetic physician office marker for offline UI demonstration.',
    },
    {
      id: 'demo-pharm-1',
      name: '[DEMO] Central Community Pharmacy',
      category: 'pharmacy',
      dLat: 0.06,
      dLng: 0.09,
      emergencyCapable: false,
      note: 'Synthetic pharmacy marker for offline UI demonstration.',
    },
    {
      id: 'demo-pharm-2',
      name: '[DEMO] Greenfield Wellness Pharmacy',
      category: 'pharmacy',
      dLat: -0.25,
      dLng: -0.31,
      emergencyCapable: false,
      note: 'Synthetic pharmacy marker for offline UI demonstration.',
    },
    {
      id: 'demo-lab-1',
      name: '[DEMO] Precision Clinical Diagnostics Lab',
      category: 'laboratory',
      dLat: 0.22,
      dLng: -0.35,
      emergencyCapable: false,
      note: 'Synthetic diagnostic laboratory marker for offline UI demonstration.',
    },
    {
      id: 'demo-emerg-1',
      name: '[DEMO] District Urgent Trauma & Ambulance Post',
      category: 'emergency',
      dLat: -0.19,
      dLng: 0.17,
      emergencyCapable: true,
      note: 'Synthetic emergency post marker for offline UI demonstration.',
    },
    {
      id: 'demo-clinic-3',
      name: '[DEMO] Westgate Pediatric & Maternal Clinic',
      category: 'clinic',
      dLat: 0.55,
      dLng: 0.36,
      emergencyCapable: false,
      note: 'Synthetic clinic marker for offline UI demonstration.',
    },
    {
      id: 'demo-pharm-3',
      name: '[DEMO] Riverside 24/7 Apothecary',
      category: 'pharmacy',
      dLat: -0.46,
      dLng: 0.08,
      emergencyCapable: false,
      note: 'Synthetic pharmacy marker for offline UI demonstration.',
    },
    {
      id: 'demo-lab-2',
      name: '[DEMO] Meridian Pathology & Imaging Center',
      category: 'laboratory',
      dLat: 0.14,
      dLng: 0.48,
      emergencyCapable: false,
      note: 'Synthetic laboratory marker for offline UI demonstration.',
    },
  ];

  return templates.map((t) => {
    const lat = Math.max(-89.9, Math.min(89.9, centerLat + t.dLat * scale));
    const lng = Math.max(-179.9, Math.min(179.9, centerLng + (t.dLng * scale) / cosLat));
    return {
      id: t.id,
      osmType: null,
      osmId: null,
      name: t.name,
      hasOfficialName: true,
      category: t.category,
      categories:
        t.emergencyCapable === true && t.category !== 'emergency'
          ? [t.category, 'emergency']
          : [t.category],
      latitude: Math.round(lat * 1e6) / 1e6,
      longitude: Math.round(lng * 1e6) / 1e6,
      address: null,
      contact: { phone: null, website: null },
      metadata: {
        operator: null,
        openingHours: null,
        emergencyCapable: t.emergencyCapable,
        beds: null, // Never fabricate bed capacity
        specialty: null,
        wheelchair: null,
        demoNote: t.note,
      },
      missingFields: ['address', 'phone', 'openingHours', 'beds'],
      dataSource: 'synthetic_demo',
      isSyntheticDemo: true,
      verificationStatus: 'synthetic_demonstration_only',
      attribution: 'Synthetic Demonstration Dataset — NOT live OpenStreetMap or verified facility data',
    };
  });
}

function makeCacheKey(lat, lng, radiusKm) {
  // Coarse grid key (~110m precision) to maximize safe cache hits without storing precise user GPS
  return `${Number(lat).toFixed(3)}:${Number(lng).toFixed(3)}:${Number(radiusKm).toFixed(1)}`;
}

function getCachedEntry(key, ttlMs) {
  if (ttlMs <= 0) return null;
  const entry = facilityCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > ttlMs) {
    facilityCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedEntry(key, value) {
  if (facilityCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = facilityCache.keys().next().value;
    if (oldestKey) facilityCache.delete(oldestKey);
  }
  facilityCache.set(key, { ...value, cachedAt: Date.now() });
}

/**
 * Fetches healthcare facilities from OpenStreetMap Overpass API with timeout,
 * malformed-response protection, deduplication, and short-lived caching.
 * Gracefully degrades to a clearly-tagged synthetic demonstration dataset only
 * if Overpass is unreachable or fails, and NEVER mixes live and synthetic rows.
 */
export async function fetchFacilitiesAround({
  lat,
  lng,
  radiusKm = DEFAULT_RADIUS_KM,
  category = 'all',
  query = '',
  limit = 200,
  demoMode = false,
} = {}) {
  const coordCheck = validateCoordinates(lat, lng);
  if (!coordCheck.ok) {
    const err = new Error(coordCheck.error);
    err.statusCode = 400;
    err.code = 'INVALID_COORDINATES';
    throw err;
  }

  const radiusCheck = validateRadiusKm(radiusKm);
  if (!radiusCheck.ok) {
    const err = new Error(radiusCheck.error);
    err.statusCode = 400;
    err.code = 'INVALID_RADIUS';
    throw err;
  }

  const categoryCheck = validateCategory(category);
  if (!categoryCheck.ok) {
    const err = new Error(categoryCheck.error);
    err.statusCode = 400;
    err.code = 'INVALID_CATEGORY';
    throw err;
  }

  const queryCheck = validateSearchQuery(query, { required: false });
  if (!queryCheck.ok) {
    const err = new Error(queryCheck.error);
    err.statusCode = 400;
    err.code = 'INVALID_QUERY';
    throw err;
  }

  const safeLimit = Math.min(400, Math.max(1, Number.parseInt(limit, 10) || 200));
  const config = getGeoProviderConfig();

  let rawFacilities = [];
  let dataSource = 'openstreetmap_overpass';
  let isSyntheticDemo = false;
  let providerStatus = 'live';
  let providerWarning = null;
  let cacheHit = false;

  if (demoMode) {
    rawFacilities = buildSyntheticDemoFacilities(coordCheck.lat, coordCheck.lng, radiusCheck.radiusKm);
    dataSource = 'synthetic_demo';
    isSyntheticDemo = true;
    providerStatus = 'demo_mode';
    providerWarning =
      'Demonstration Mode active: displaying clearly labelled synthetic facility placeholders, not live OpenStreetMap data.';
  } else {
    const cacheKey = makeCacheKey(coordCheck.lat, coordCheck.lng, radiusCheck.radiusKm);
    const cached = getCachedEntry(cacheKey, config.cacheTtlMs);

    if (cached) {
      rawFacilities = cached.facilities;
      cacheHit = true;
    } else {
      const overpassQuery = buildOverpassQuery(
        coordCheck.lat,
        coordCheck.lng,
        radiusCheck.radiusKm
      );
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), config.timeoutMs);

      try {
        const response = await fetchImpl(config.overpassUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Accept: 'application/json',
            'User-Agent': config.userAgent,
          },
          body: `data=${encodeURIComponent(overpassQuery)}`,
          signal: controller.signal,
        });

        if (!response || !response.ok) {
          throw new Error(`Overpass API returned HTTP ${response?.status ?? 'UNKNOWN'}`);
        }

        const payload = await response.json();
        if (!payload || !Array.isArray(payload.elements)) {
          throw new Error('Malformed Overpass API response: missing elements array.');
        }

        const normalized = [];
        for (const el of payload.elements) {
          const item = normalizeOsmElement(el);
          if (item) normalized.push(item);
        }

        rawFacilities = deduplicateFacilities(normalized);
        setCachedEntry(cacheKey, { facilities: rawFacilities });
      } catch (err) {
        const isTimeout = err?.name === 'AbortError';
        const reason = isTimeout
          ? `OpenStreetMap Overpass API timed out after ${config.timeoutMs} ms.`
          : `OpenStreetMap Overpass API unavailable (${err?.message || 'network error'}).`;

        logger.warn('Geo Intelligence provider fallback activated', {
          reason: isTimeout ? 'provider_timeout' : 'provider_unavailable',
          radiusKm: radiusCheck.radiusKm,
        });

        // Graceful degradation: never crash UI, clearly tag synthetic demo data
        rawFacilities = buildSyntheticDemoFacilities(
          coordCheck.lat,
          coordCheck.lng,
          radiusCheck.radiusKm
        );
        dataSource = 'synthetic_demo';
        isSyntheticDemo = true;
        providerStatus = isTimeout ? 'timeout_fallback_demo' : 'unavailable_fallback_demo';
        providerWarning = `${reason} Showing clearly labelled synthetic demonstration markers instead of live data.`;
      } finally {
        clearTimeout(timeoutHandle);
      }
    }
  }

  // Filter strictly within requested radius & sort by straight-line Haversine distance
  let filtered = filterAndSortByRadius(
    rawFacilities,
    coordCheck.lat,
    coordCheck.lng,
    radiusCheck.radiusKm
  );

  // Category filter
  if (categoryCheck.category !== 'all') {
    filtered = filtered.filter(
      (f) =>
        f.category === categoryCheck.category ||
        (Array.isArray(f.categories) && f.categories.includes(categoryCheck.category))
    );
  }

  // Name / address / specialty text search
  if (queryCheck.query) {
    const needle = queryCheck.query.toLowerCase();
    filtered = filtered.filter((f) => {
      const hay = [
        f.name,
        f.category,
        f.address,
        f.metadata?.operator,
        f.metadata?.specialty,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }

  const totalMatched = filtered.length;
  const facilities = filtered.slice(0, safeLimit);

  return {
    origin: {
      latitude: coordCheck.lat,
      longitude: coordCheck.lng,
    },
    radiusKm: radiusCheck.radiusKm,
    category: categoryCheck.category,
    query: queryCheck.query || null,
    distanceMethodology:
      'Straight-line (great-circle) Haversine distance in kilometers. Not driving distance or road travel time.',
    dataSource,
    isSyntheticDemo,
    providerStatus,
    providerWarning,
    cacheHit,
    attribution: isSyntheticDemo
      ? 'Synthetic Demonstration Mode — placeholder locations only (not live OSM data).'
      : OSM_ATTRIBUTION,
    totalMatched,
    returnedCount: facilities.length,
    facilities,
  };
}

/**
 * Manual location geocoding via OpenStreetMap Nominatim (server-proxied).
 * Used when browser geolocation is denied or when user searches a city/area.
 */
export async function geocodeLocationQuery(qInput) {
  const check = validateSearchQuery(qInput, { required: true });
  if (!check.ok) {
    const err = new Error(check.error);
    err.statusCode = 400;
    err.code = 'INVALID_QUERY';
    throw err;
  }

  const config = getGeoProviderConfig();
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), Math.min(config.timeoutMs, 6500));

  try {
    const url = new URL(config.nominatimUrl);
    url.searchParams.set('q', check.query);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '5');
    url.searchParams.set('addressdetails', '1');

    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': config.userAgent,
      },
      signal: controller.signal,
    });

    if (!response || !response.ok) {
      throw new Error(`Nominatim returned HTTP ${response?.status ?? 'UNKNOWN'}`);
    }

    const rows = await response.json();
    if (!Array.isArray(rows)) {
      throw new Error('Malformed Nominatim geocoding response.');
    }

    const locations = rows
      .map((row) => {
        const lat = Number(row?.lat);
        const lng = Number(row?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return {
          displayName: String(row.display_name || check.query),
          latitude: Math.round(lat * 1e6) / 1e6,
          longitude: Math.round(lng * 1e6) / 1e6,
          type: row.type || null,
          source: 'openstreetmap_nominatim',
        };
      })
      .filter(Boolean);

    return {
      query: check.query,
      providerStatus: 'live',
      attribution: 'Geocoding © OpenStreetMap contributors (Nominatim)',
      locations,
    };
  } catch (err) {
    logger.warn('Geo Intelligence geocoder unavailable', {
      reason: err?.name === 'AbortError' ? 'timeout' : 'unavailable',
    });
    return {
      query: check.query,
      providerStatus: err?.name === 'AbortError' ? 'timeout' : 'unavailable',
      providerWarning:
        'External location geocoder is temporarily unavailable. You can still select a preset city or enter decimal coordinates.',
      attribution: 'Geocoding © OpenStreetMap contributors (Nominatim)',
      locations: [],
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
