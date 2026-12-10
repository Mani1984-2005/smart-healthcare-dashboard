// tests/geoIntelligence.test.js
//
// Frontend automated tests for Phase 2 — Geo Intelligence:
//   - API client endpoints & query parameters
//   - Category filter state & Radius filter state
//   - deck.gl layer visibility toggles & GPU mutual exclusivity
//   - Map empty state & spatial marker clustering
//   - Browser geolocation permission denial & fallback handling
//   - Route registration, Navbar link, and security/hygiene verification

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createInitialGeoFilterState,
  setCategoryFilter,
  setRadiusFilter,
  toggleLayerVisibility,
  buildSpatialClusters,
  formatStraightLineDistance,
  requestUserGeolocation,
  fetchGeoFacilities,
  fetchNearbyFacilities,
  searchGeoFacilities,
  geocodePlaceQuery,
  fetchGeoAccessibility,
  fetchGeoDensity,
} from '../src/api/geoIntelligence.js';

const ROOT = path.resolve(process.cwd());

describe('Geo Intelligence Frontend — API Client Contract', () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  beforeEach(() => {
    calls.length = 0;
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          success: true,
          data: { facilities: [], locations: [], totalFacilities: 0, gridCells: [] },
        }),
      };
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('calls documented /api/geo/* endpoints with expected query parameters', async () => {
    await fetchGeoFacilities({ lat: 42.34, lng: -71.1, radiusKm: 10, category: 'hospital', q: 'Mass' });
    await fetchNearbyFacilities({ lat: 42.34, lng: -71.1, radiusKm: 5 });
    await searchGeoFacilities({ lat: 42.34, lng: -71.1, q: 'Clinic' });
    await geocodePlaceQuery('Boston');
    await fetchGeoAccessibility({ lat: 42.34, lng: -71.1, radiusKm: 5 });
    await fetchGeoDensity({ lat: 42.34, lng: -71.1, radiusKm: 5, demo: true });

    assert.equal(calls.length, 6);
    assert.match(calls[0].url, /\/api\/geo\/facilities\?.*lat=42\.34.*radiusKm=10.*category=hospital.*q=Mass/);
    assert.match(calls[1].url, /\/api\/geo\/nearby\?.*radiusKm=5/);
    assert.match(calls[2].url, /\/api\/geo\/search\?.*q=Clinic/);
    assert.match(calls[3].url, /\/api\/geo\/search\?.*q=Boston.*mode=geocode/);
    assert.match(calls[4].url, /\/api\/geo\/accessibility\?/);
    assert.match(calls[5].url, /\/api\/geo\/density\?.*demo=true/);
  });
});

describe('Geo Intelligence Frontend — Filter, Radius, Layer, Empty State & Geolocation', () => {
  test('updates category filter state and falls back safely on unknown category', () => {
    const initial = createInitialGeoFilterState();
    assert.equal(initial.category, 'all');

    const hosp = setCategoryFilter(initial, 'hospital');
    assert.equal(hosp.category, 'hospital');

    const invalid = setCategoryFilter(hosp, 'invalid-cat');
    assert.equal(invalid.category, 'all');
  });

  test('updates radius filter state and clamps to safe bounds (0.5–50 km)', () => {
    const initial = createInitialGeoFilterState();
    assert.equal(initial.radiusKm, 5);

    assert.equal(setRadiusFilter(initial, 10).radiusKm, 10);
    assert.equal(setRadiusFilter(initial, 0.1).radiusKm, 0.5);
    assert.equal(setRadiusFilter(initial, 120).radiusKm, 50);
    assert.equal(setRadiusFilter(initial, 'NaN').radiusKm, 5);
  });

  test('manages deck.gl layer visibility and keeps heavy aggregation layers mutually exclusive', () => {
    const initial = createInitialGeoFilterState().layers;
    assert.equal(initial.scatterplot, true);
    assert.equal(initial.geojson, true);
    assert.equal(initial.heatmap, false);

    const withHeat = toggleLayerVisibility(initial, 'heatmap');
    assert.equal(withHeat.heatmap, true);
    assert.equal(withHeat.hexagon, false);
    assert.equal(withHeat.columns, false);

    const withHex = toggleLayerVisibility(withHeat, 'hexagon');
    assert.equal(withHex.hexagon, true);
    assert.equal(withHex.heatmap, false); // Prevents overloading laptop GPUs

    const withCols = toggleLayerVisibility(withHex, 'columns');
    assert.equal(withCols.columns, true);
    assert.equal(withCols.hexagon, false);

    const withIcons = toggleLayerVisibility(withCols, 'icons');
    assert.equal(withIcons.icons, true);
    assert.equal(withIcons.columns, true);
  });

  test('handles map empty state and clusters dense facility datasets at low zoom', () => {
    assert.deepEqual(buildSpatialClusters([], 12), []);

    // Generate 30 co-located points to trigger clustering at zoom 12
    const dense = Array.from({ length: 30 }, (_, i) => ({
      id: `f-${i}`,
      name: `Facility ${i}`,
      latitude: 42.34 + (i % 3) * 0.0001,
      longitude: -71.1 + (i % 3) * 0.0001,
    }));
    const clustered = buildSpatialClusters(dense, 12, 25);
    assert.ok(clustered.length < dense.length);
    assert.ok(clustered.some((c) => c.type === 'cluster' && c.count > 1));

    // High zoom disables clustering
    const unclustered = buildSpatialClusters(dense, 16, 25);
    assert.equal(unclustered.length, 30);
    assert.ok(unclustered.every((c) => c.type === 'single'));
  });

  test('handles browser geolocation permission denial gracefully without crashing', async () => {
    const deniedGeo = {
      getCurrentPosition: (_ok, fail) => fail({ code: 1 }),
    };
    const res = await requestUserGeolocation(deniedGeo);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'denied');
    assert.match(res.message, /denied/i);
    assert.match(res.message, /manual/i);

    const unsupported = await requestUserGeolocation(null);
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.reason, 'unsupported');
  });

  test('formats straight-line distance explicitly without claiming travel time', () => {
    assert.equal(formatStraightLineDistance(0.45), '450 m (straight-line)');
    assert.equal(formatStraightLineDistance(3.456), '3.46 km (straight-line)');
    assert.equal(formatStraightLineDistance(null), 'Distance unavailable');
  });
});

describe('Geo Intelligence Integration — Routing, Components & Source Hygiene', () => {
  test('registers /geo-intelligence in App.jsx while keeping existing routes intact', () => {
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
    assert.match(appSrc, /GeoIntelligencePage/);
    assert.match(appSrc, /path="\/geo-intelligence"/);
    assert.match(appSrc, /path="\/prescription-ocr"/);
    assert.match(appSrc, /path="\/pharmacy"/);

    const navSrc = fs.readFileSync(path.join(ROOT, 'src/components/Navbar.jsx'), 'utf8');
    assert.match(navSrc, /"Geo Intelligence"/);
  });

  test('contains all 11 modular geo components with zero raw HTML injection', () => {
    const expectedFiles = [
      'GeoMapCanvas.jsx',
      'FacilityMarker.jsx',
      'FacilityDetailsPanel.jsx',
      'FacilitySearchBar.jsx',
      'FacilityCategoryFilter.jsx',
      'RadiusSelector.jsx',
      'GeoLayerControls.jsx',
      'Geo3DVisualization.jsx',
      'AccessibilityInsights.jsx',
      'GeoDashboardMetrics.jsx',
      'GeoMapLegend.jsx',
    ];

    for (const file of expectedFiles) {
      const fullPath = path.join(ROOT, 'src/components/geo', file);
      assert.ok(fs.existsSync(fullPath), `Missing component: ${file}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(!content.includes('dangerouslySetInnerHTML'), `${file} must not use dangerouslySetInnerHTML`);
      assert.ok(!content.includes('innerHTML'), `${file} must not use innerHTML`);
    }
  });
});
