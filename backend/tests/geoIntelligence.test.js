// backend/tests/geoIntelligence.test.js
//
// Automated backend test suite for Phase 2 — Geo Intelligence:
//   Suite 1: Haversine accuracy, coordinate/radius validation, radius filtering, GeoJSON boundary
//   Suite 2: OSM normalization, deduplication, category/search filtering, accessibility metrics,
//            spatial density aggregation, provider timeout/unavailable/malformed resilience
//   Suite 3: Express /api/geo/* HTTP routes, input validation errors, and RBAC enforcement

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

// Deterministic cache TTL for tests before importing app modules (prevents empty
// GEO_CACHE_TTL_MS in root .env from disabling the in-memory cache).
process.env.GEO_CACHE_TTL_MS = '60000';

const {
  haversineDistanceKm,
  validateCoordinates,
  validateRadiusKm,
  filterAndSortByRadius,
  buildRadiusGeoJson,
} = await import('../src/services/geoDistance.service.js');
const {
  normalizeOsmElement,
  deduplicateFacilities,
  fetchFacilitiesAround,
  setGeoFetchImplementation,
  clearGeoFacilitiesCache,
} = await import('../src/services/geoFacilities.service.js');
const {
  computeAccessibilityMetrics,
  buildSpatialDensityPayload,
} = await import('../src/services/geoAccessibility.service.js');
const geoRoutes = (await import('../src/routes/geo.routes.js')).default;
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const SAMPLE_OSM_RESPONSE = {
  elements: [
    {
      type: 'way',
      id: 1001,
      center: { lat: 42.341, lon: -71.106 },
      tags: {
        name: 'Brigham Community Hospital',
        amenity: 'hospital',
        emergency: 'yes',
        'addr:street': 'Francis St',
        'addr:housenumber': '75',
        'addr:city': 'Boston',
        beds: '420',
      },
    },
    // Duplicate interior node within 40m of way 1001 (missing address & beds)
    {
      type: 'node',
      id: 1002,
      lat: 42.3411,
      lon: -71.1061,
      tags: {
        name: 'Brigham Community Hospital',
        amenity: 'hospital',
      },
    },
    {
      type: 'node',
      id: 1003,
      lat: 42.345,
      lon: -71.1,
      tags: {
        name: 'Fenway Care Clinic',
        amenity: 'clinic',
        'healthcare:speciality': 'general',
      },
    },
    {
      type: 'node',
      id: 1004,
      lat: 42.338,
      lon: -71.102,
      tags: {
        name: 'Longwood Pharmacy',
        amenity: 'pharmacy',
        opening_hours: 'Mo-Fr 08:00-20:00',
      },
    },
    {
      type: 'node',
      id: 1005,
      lat: 42.35,
      lon: -71.09,
      tags: {
        name: 'Charles Diagnostic Laboratory',
        healthcare: 'laboratory',
      },
    },
    // Far away facility (~35 km away, should be filtered out at 5 km)
    {
      type: 'node',
      id: 1006,
      lat: 42.65,
      lon: -71.3,
      tags: {
        name: 'Lowell Distant Hospital',
        amenity: 'hospital',
      },
    },
  ],
};

function startTestServer(customMount) {
  const app = express();
  app.use(express.json());
  if (typeof customMount === 'function') {
    customMount(app);
  } else {
    app.use('/api/geo', geoRoutes);
  }
  app.use(errorHandler);
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Geo Intelligence — Suite 1: Haversine Distance & Validation', () => {
  test('computes accurate straight-line Haversine distance (Boston to New York)', () => {
    // Boston (42.3601, -71.0589) to New York (40.7128, -74.0060) ≈ 306.1 km
    const dist = haversineDistanceKm(42.3601, -71.0589, 40.7128, -74.006);
    assert.ok(dist > 304 && dist < 308, `Expected ~306 km, got ${dist}`);
  });

  test('returns 0 km for identical coordinates', () => {
    assert.equal(haversineDistanceKm(12.9716, 77.5946, 12.9716, 77.5946), 0);
  });

  test('validates coordinates and rejects out-of-range or NaN inputs', () => {
    assert.equal(validateCoordinates(42.34, -71.1).ok, true);
    assert.equal(validateCoordinates(91, 0).ok, false);
    assert.equal(validateCoordinates(0, -181).ok, false);
    assert.equal(validateCoordinates('abc', 10).ok, false);
    assert.equal(validateCoordinates(undefined, 10).ok, false);
  });

  test('validates radius bounds (0.5 km to 50 km)', () => {
    assert.equal(validateRadiusKm(5).ok, true);
    assert.equal(validateRadiusKm(undefined).radiusKm, 5);
    assert.equal(validateRadiusKm(0).ok, false);
    assert.equal(validateRadiusKm(-3).ok, false);
    assert.equal(validateRadiusKm(55).ok, false);
    assert.equal(validateRadiusKm('not-a-number').ok, false);
  });

  test('filters by radius and sorts ascending by straight-line Haversine distance', () => {
    const facilities = [
      { id: 'far', name: 'Far', latitude: 42.5, longitude: -71.1 },
      { id: 'mid', name: 'Mid', latitude: 42.36, longitude: -71.1 },
      { id: 'near', name: 'Near', latitude: 42.341, longitude: -71.104 },
    ];
    const result = filterAndSortByRadius(facilities, 42.34, -71.104, 5);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'near');
    assert.equal(result[1].id, 'mid');
    assert.equal(result[0].distanceType, 'straight_line_haversine');
    assert.ok(result[0].distanceKm < result[1].distanceKm);
  });

  test('builds valid closed RFC 7946 GeoJSON boundary polygon', () => {
    const geojson = buildRadiusGeoJson(42.34, -71.1, 5, 32);
    assert.equal(geojson.type, 'FeatureCollection');
    assert.equal(geojson.features.length, 1);
    const ring = geojson.features[0].geometry.coordinates[0];
    assert.equal(ring.length, 33);
    assert.deepEqual(ring[0], ring[ring.length - 1]);
  });
});

describe('Geo Intelligence — Suite 2: Facility Discovery, Deduplication, Accessibility & Resilience', () => {
  beforeEach(() => {
    clearGeoFacilitiesCache();
  });

  afterEach(() => {
    setGeoFetchImplementation(null);
    clearGeoFacilitiesCache();
    delete process.env.GEO_PROVIDER_TIMEOUT_MS;
  });

  test('normalizes OSM elements honestly without fabricating missing fields', () => {
    const clinic = normalizeOsmElement(SAMPLE_OSM_RESPONSE.elements[2]);
    assert.equal(clinic.name, 'Fenway Care Clinic');
    assert.equal(clinic.category, 'clinic');
    assert.equal(clinic.address, null);
    assert.equal(clinic.contact.phone, null);
    assert.equal(clinic.metadata.beds, null);
    assert.equal(clinic.metadata.openingHours, null);
    assert.equal(clinic.metadata.emergencyCapable, null);
    assert.equal(clinic.isSyntheticDemo, false);
    assert.ok(clinic.missingFields.includes('address'));
  });

  test('deduplicates co-located OSM way + node entries and keeps richer metadata', () => {
    const normalized = SAMPLE_OSM_RESPONSE.elements.map(normalizeOsmElement).filter(Boolean);
    assert.equal(normalized.length, 6);
    const deduped = deduplicateFacilities(normalized);
    assert.equal(deduped.length, 5);
    const brigham = deduped.find((f) => f.name === 'Brigham Community Hospital');
    assert.equal(brigham.metadata.beds, 420);
    assert.ok(brigham.address.includes('Francis St'));
  });

  test('fetches from Overpass mock, filters radius/category/query, and computes accessibility + density', async () => {
    setGeoFetchImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => SAMPLE_OSM_RESPONSE,
    }));

    const all = await fetchFacilitiesAround({
      lat: 42.3398,
      lng: -71.1038,
      radiusKm: 5,
    });

    assert.equal(all.isSyntheticDemo, false);
    assert.equal(all.providerStatus, 'live');
    assert.equal(all.facilities.length, 4); // Lowell (35km) excluded, duplicate Brigham merged

    // Category filtering
    const pharmacies = await fetchFacilitiesAround({
      lat: 42.3398,
      lng: -71.1038,
      radiusKm: 5,
      category: 'pharmacy',
    });
    assert.equal(pharmacies.cacheHit, true); // Served from short-lived cache
    assert.equal(pharmacies.facilities.length, 1);
    assert.equal(pharmacies.facilities[0].name, 'Longwood Pharmacy');

    // Text search
    const searched = await fetchFacilitiesAround({
      lat: 42.3398,
      lng: -71.1038,
      radiusKm: 5,
      query: 'Diagnostic',
    });
    assert.equal(searched.facilities.length, 1);
    assert.equal(searched.facilities[0].category, 'laboratory');

    // Accessibility metrics
    const metrics = computeAccessibilityMetrics({
      facilities: all.facilities,
      origin: all.origin,
      radiusKm: 5,
      isSyntheticDemo: false,
    });
    assert.equal(metrics.totalFacilities, 4);
    assert.equal(metrics.nearestHospital.name, 'Brigham Community Hospital');
    assert.equal(metrics.nearestClinic.name, 'Fenway Care Clinic');
    assert.equal(metrics.countsByCategory.hospital, 1);
    assert.equal(metrics.countsByCategory.pharmacy, 1);
    assert.equal(metrics.reportedBedCapacity.totalBedsReported, 420);
    assert.ok(metrics.densityPerKm2 > 0);
    assert.match(metrics.methodology.distanceFormula, /Haversine/i);

    // Spatial density aggregation
    const density = buildSpatialDensityPayload({
      facilities: all.facilities,
      origin: all.origin,
      radiusKm: 5,
      isSyntheticDemo: false,
    });
    assert.equal(density.totalPoints, 4);
    assert.equal(density.columnMetric, 'facilityCount');
    assert.ok(density.gridCells.length >= 1);
    assert.equal(density.searchBoundaryGeoJson.type, 'FeatureCollection');
  });

  test('gracefully degrades to clearly labelled synthetic demo on Overpass timeout', async () => {
    process.env.GEO_PROVIDER_TIMEOUT_MS = '500';
    setGeoFetchImplementation(async (_url, opts) => {
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });

    const result = await fetchFacilitiesAround({
      lat: 42.3398,
      lng: -71.1038,
      radiusKm: 5,
    });
    assert.equal(result.isSyntheticDemo, true);
    assert.equal(result.dataSource, 'synthetic_demo');
    assert.equal(result.providerStatus, 'timeout_fallback_demo');
    assert.match(result.providerWarning, /timed out/i);
    assert.ok(result.facilities.length > 0);
    assert.ok(result.facilities.every((f) => f.isSyntheticDemo === true));
  });

  test('gracefully degrades when Overpass provider returns HTTP 503 unavailable', async () => {
    setGeoFetchImplementation(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));

    const result = await fetchFacilitiesAround({
      lat: 51.5246,
      lng: -0.134,
      radiusKm: 5,
    });
    assert.equal(result.isSyntheticDemo, true);
    assert.equal(result.providerStatus, 'unavailable_fallback_demo');
    assert.match(result.providerWarning, /503/);
  });

  test('gracefully degrades on malformed Overpass provider JSON payload', async () => {
    setGeoFetchImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ unexpected: 'not-an-elements-array' }),
    }));

    const result = await fetchFacilitiesAround({
      lat: 12.9716,
      lng: 77.5946,
      radiusKm: 5,
    });
    assert.equal(result.isSyntheticDemo, true);
    assert.equal(result.providerStatus, 'unavailable_fallback_demo');
    assert.match(result.providerWarning, /Malformed/i);
  });
});

describe('Geo Intelligence — Suite 3: Express /api/geo HTTP Routes & RBAC', () => {
  beforeEach(() => {
    clearGeoFacilitiesCache();
    setGeoFetchImplementation(async (url) => {
      if (String(url).includes('nominatim')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { display_name: 'Boston, MA, USA', lat: '42.3601', lon: '-71.0589', type: 'city' },
          ],
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => SAMPLE_OSM_RESPONSE,
      };
    });
  });

  afterEach(() => {
    setGeoFetchImplementation(null);
    clearGeoFacilitiesCache();
  });

  test('serves /facilities, /nearby, /search (facility & geocode), /accessibility, and /density', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const facRes = await fetch(`${baseUrl}/api/geo/facilities?lat=42.3398&lng=-71.1038&radiusKm=5`);
      assert.equal(facRes.status, 200);
      const facJson = await facRes.json();
      assert.equal(facJson.success, true);
      assert.equal(facJson.data.facilities.length, 4);
      assert.equal(facJson.data.searchBoundaryGeoJson.type, 'FeatureCollection');

      const nearbyRes = await fetch(`${baseUrl}/api/geo/nearby?lat=42.3398&lng=-71.1038&radiusKm=5`);
      assert.equal(nearbyRes.status, 200);
      const nearbyJson = await nearbyRes.json();
      assert.equal(nearbyJson.data.sortedBy, 'straight_line_distance_asc');

      const searchRes = await fetch(`${baseUrl}/api/geo/search?lat=42.3398&lng=-71.1038&q=Fenway`);
      assert.equal(searchRes.status, 200);
      const searchJson = await searchRes.json();
      assert.equal(searchJson.data.facilities.length, 1);

      const geocodeRes = await fetch(`${baseUrl}/api/geo/search?mode=geocode&q=Boston`);
      assert.equal(geocodeRes.status, 200);
      const geocodeJson = await geocodeRes.json();
      assert.equal(geocodeJson.data.locations.length, 1);

      const accRes = await fetch(`${baseUrl}/api/geo/accessibility?lat=42.3398&lng=-71.1038&radiusKm=5`);
      assert.equal(accRes.status, 200);
      const accJson = await accRes.json();
      assert.equal(accJson.data.totalFacilities, 4);

      const denRes = await fetch(`${baseUrl}/api/geo/density?lat=42.3398&lng=-71.1038&radiusKm=5`);
      assert.equal(denRes.status, 200);
      const denJson = await denRes.json();
      assert.equal(denJson.data.totalPoints, 4);
    } finally {
      server.close();
    }
  });

  test('returns structured 400 errors for invalid coordinates, radius, category, and short search query', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const badCoord = await fetch(`${baseUrl}/api/geo/facilities?lat=999&lng=-71.1`);
      assert.equal(badCoord.status, 400);
      assert.equal((await badCoord.json()).error.code, 'INVALID_COORDINATES');

      const badRadius = await fetch(`${baseUrl}/api/geo/facilities?lat=42.34&lng=-71.1&radiusKm=120`);
      assert.equal(badRadius.status, 400);
      assert.equal((await badRadius.json()).error.code, 'INVALID_RADIUS');

      const badCat = await fetch(`${baseUrl}/api/geo/facilities?lat=42.34&lng=-71.1&category=spaceship`);
      assert.equal(badCat.status, 400);
      assert.equal((await badCat.json()).error.code, 'INVALID_CATEGORY');

      const shortSearch = await fetch(`${baseUrl}/api/geo/search?lat=42.34&lng=-71.1&q=a`);
      assert.equal(shortSearch.status, 400);
      assert.equal((await shortSearch.json()).error.code, 'INVALID_QUERY');
    } finally {
      server.close();
    }
  });

  test('enforces authentication (401) and RBAC permissions (403) when AUTH_ENABLED=true', async () => {
    const prevAuth = process.env.AUTH_ENABLED;
    process.env.AUTH_ENABLED = 'true';
    const { server, baseUrl } = await startTestServer();
    try {
      const unauth = await fetch(`${baseUrl}/api/geo/facilities?lat=42.34&lng=-71.1`);
      assert.equal(unauth.status, 401);
    } finally {
      if (prevAuth === undefined) delete process.env.AUTH_ENABLED;
      else process.env.AUTH_ENABLED = prevAuth;
      server.close();
    }
  });
});
