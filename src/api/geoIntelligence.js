// src/api/geoIntelligence.js
//
// Frontend service layer and pure state utilities for MediCare Pro Phase 2 —
// Geo Intelligence. Communicates exclusively with backend /api/geo/* proxy
// routes; never calls external providers directly from the browser or exposes
// provider secrets.

import { apiClient } from './client.js';

export const GEO_CATEGORIES = Object.freeze([
  { id: 'all', label: 'All Facilities', color: '#0B192C' },
  { id: 'hospital', label: 'Hospitals', color: '#2A7D75' },
  { id: 'clinic', label: 'Clinics', color: '#0E9F8B' },
  { id: 'doctors', label: 'Doctors', color: '#2563EB' },
  { id: 'pharmacy', label: 'Pharmacies', color: '#0B192C' },
  { id: 'laboratory', label: 'Laboratories', color: '#6366F1' },
  { id: 'emergency', label: 'Emergency', color: '#E58A78' },
]);

export const CATEGORY_COLOR_MAP = Object.freeze(
  Object.fromEntries(GEO_CATEGORIES.map((c) => [c.id, c.color]))
);

export const CATEGORY_RGB_MAP = Object.freeze({
  hospital: [42, 125, 117],
  clinic: [14, 159, 139],
  doctors: [37, 99, 235],
  pharmacy: [11, 25, 44],
  laboratory: [99, 102, 241],
  emergency: [229, 138, 120],
});

export const RADIUS_PRESETS = Object.freeze([2, 5, 10, 25]);
export const MIN_RADIUS_KM = 0.5;
export const MAX_RADIUS_KM = 50;

export const PRESET_LOCATIONS = Object.freeze([
  { label: 'Boston Medical District, US', latitude: 42.3398, longitude: -71.1038 },
  { label: 'London Bloomsbury, UK', latitude: 51.5246, longitude: -0.134 },
  { label: 'Bengaluru Central, IN', latitude: 12.9716, longitude: 77.5946 },
  { label: 'Toronto Hospital Row, CA', latitude: 43.6584, longitude: -79.3886 },
  { label: 'Singapore Novena HealthCity, SG', latitude: 1.3212, longitude: 103.8458 },
]);

// Lightweight default deck.gl layer visibility so normal laptops never load
// all heavy WebGL aggregation layers simultaneously.
export const INITIAL_LAYER_STATE = Object.freeze({
  scatterplot: true,
  icons: false,
  heatmap: false,
  hexagon: false,
  columns: false,
  geojson: true,
});

export function createInitialGeoFilterState() {
  return {
    category: 'all',
    radiusKm: 5,
    searchQuery: '',
    viewMode: '2d', // '2d' (Leaflet) | '3d' (deck.gl)
    layers: { ...INITIAL_LAYER_STATE },
    demoMode: false,
  };
}

export function setCategoryFilter(state, nextCategory) {
  const valid = GEO_CATEGORIES.some((c) => c.id === nextCategory);
  return {
    ...state,
    category: valid ? nextCategory : 'all',
  };
}

export function setRadiusFilter(state, nextRadius) {
  const parsed = Number(nextRadius);
  if (!Number.isFinite(parsed)) return state;
  const clamped = Math.min(MAX_RADIUS_KM, Math.max(MIN_RADIUS_KM, Math.round(parsed * 10) / 10));
  return {
    ...state,
    radiusKm: clamped,
  };
}

/**
 * Toggles a deck.gl layer while keeping heavy GPU aggregation layers
 * (heatmap, hexagon, columns) mutually exclusive by default for laptop smoothness.
 */
export function toggleLayerVisibility(layers, layerKey) {
  if (!Object.prototype.hasOwnProperty.call(INITIAL_LAYER_STATE, layerKey)) {
    return layers;
  }
  const nextVal = !layers[layerKey];
  const next = { ...layers, [layerKey]: nextVal };

  if (nextVal && (layerKey === 'heatmap' || layerKey === 'hexagon' || layerKey === 'columns')) {
    if (layerKey !== 'heatmap') next.heatmap = false;
    if (layerKey !== 'hexagon') next.hexagon = false;
    if (layerKey !== 'columns') next.columns = false;
  }

  return next;
}

export function formatStraightLineDistance(distanceKm) {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm)) {
    return 'Distance unavailable';
  }
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m (straight-line)`;
  }
  return `${distanceKm.toFixed(2)} km (straight-line)`;
}

/**
 * Lightweight zoom-aware spatial clustering for Leaflet 2D map when displaying
 * larger facility counts without external CJS plugin conflicts.
 */
export function buildSpatialClusters(facilities = [], zoom = 13, clusterThreshold = 25) {
  if (!Array.isArray(facilities) || facilities.length === 0) return [];
  if (zoom >= 15 || facilities.length <= clusterThreshold) {
    return facilities.map((f) => ({
      type: 'single',
      id: f.id,
      latitude: f.latitude,
      longitude: f.longitude,
      facility: f,
    }));
  }

  // Grid cell size scales inversely with zoom level
  const cellDeg = Math.max(0.004, 18 / Math.pow(2, zoom));
  const buckets = new Map();

  for (const f of facilities) {
    if (!Number.isFinite(f?.latitude) || !Number.isFinite(f?.longitude)) continue;
    const key = `${Math.floor(f.latitude / cellDeg)}:${Math.floor(f.longitude / cellDeg)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(f);
  }

  const output = [];
  for (const [key, items] of buckets.entries()) {
    if (items.length === 1) {
      output.push({
        type: 'single',
        id: items[0].id,
        latitude: items[0].latitude,
        longitude: items[0].longitude,
        facility: items[0],
      });
    } else {
      const avgLat = items.reduce((sum, i) => sum + i.latitude, 0) / items.length;
      const avgLng = items.reduce((sum, i) => sum + i.longitude, 0) / items.length;
      output.push({
        type: 'cluster',
        id: `cluster-${key}`,
        latitude: avgLat,
        longitude: avgLng,
        count: items.length,
        facilities: items,
      });
    }
  }

  return output;
}

/**
 * Helper to execute browser geolocation ONLY after explicit user trigger.
 * Returns normalized result with graceful permission-denied handling.
 */
export function requestUserGeolocation(geolocationApi = globalThis?.navigator?.geolocation) {
  return new Promise((resolve) => {
    if (!geolocationApi || typeof geolocationApi.getCurrentPosition !== 'function') {
      resolve({
        ok: false,
        reason: 'unsupported',
        message: 'Browser geolocation is unavailable in this environment. Use manual location search instead.',
      });
      return;
    }

    geolocationApi.getCurrentPosition(
      (pos) => {
        const lat = Number(pos?.coords?.latitude);
        const lng = Number(pos?.coords?.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          resolve({
            ok: false,
            reason: 'invalid',
            message: 'Could not read valid device coordinates. Use manual location search instead.',
          });
          return;
        }
        resolve({
          ok: true,
          latitude: Math.round(lat * 1e6) / 1e6,
          longitude: Math.round(lng * 1e6) / 1e6,
          accuracyMeters: pos.coords.accuracy ?? null,
        });
      },
      (err) => {
        const denied = err?.code === 1;
        resolve({
          ok: false,
          reason: denied ? 'denied' : err?.code === 3 ? 'timeout' : 'unavailable',
          message: denied
            ? 'Location permission was denied. Manual location search and preset areas remain fully available.'
            : err?.code === 3
            ? 'Location lookup timed out. Try again or enter a city/area manually.'
            : 'Device location is currently unavailable. Use manual location search instead.',
        });
      },
      {
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 60000,
      }
    );
  });
}

function buildGeoParams({ lat, lng, radiusKm, category, q, limit, demo, mode } = {}) {
  const params = {};
  if (lat !== undefined && lat !== null) params.lat = String(lat);
  if (lng !== undefined && lng !== null) params.lng = String(lng);
  if (radiusKm !== undefined && radiusKm !== null) params.radiusKm = String(radiusKm);
  if (category && category !== 'all') params.category = String(category);
  if (q && String(q).trim()) params.q = String(q).trim();
  if (limit !== undefined && limit !== null) params.limit = String(limit);
  if (demo) params.demo = 'true';
  if (mode) params.mode = String(mode);
  return params;
}

export async function fetchGeoFacilities(options = {}, { signal } = {}) {
  const res = await apiClient.get('/geo/facilities', {
    params: buildGeoParams(options),
    signal,
  });
  return res.data?.data ?? res.data;
}

export async function fetchNearbyFacilities(options = {}, { signal } = {}) {
  const res = await apiClient.get('/geo/nearby', {
    params: buildGeoParams(options),
    signal,
  });
  return res.data?.data ?? res.data;
}

export async function searchGeoFacilities(options = {}, { signal } = {}) {
  const res = await apiClient.get('/geo/search', {
    params: buildGeoParams(options),
    signal,
  });
  return res.data?.data ?? res.data;
}

export async function geocodePlaceQuery(query, { signal } = {}) {
  const res = await apiClient.get('/geo/search', {
    params: buildGeoParams({ mode: 'geocode', q: query }),
    signal,
  });
  return res.data?.data ?? res.data;
}

export async function fetchGeoAccessibility(options = {}, { signal } = {}) {
  const res = await apiClient.get('/geo/accessibility', {
    params: buildGeoParams(options),
    signal,
  });
  return res.data?.data ?? res.data;
}

export async function fetchGeoDensity(options = {}, { signal } = {}) {
  const res = await apiClient.get('/geo/density', {
    params: buildGeoParams(options),
    signal,
  });
  return res.data?.data ?? res.data;
}
