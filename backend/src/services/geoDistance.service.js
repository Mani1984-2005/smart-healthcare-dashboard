// backend/src/services/geoDistance.service.js
//
// Reusable geodesic math utilities for MediCare Pro Geo Intelligence.
// All distances are explicitly straight-line (great-circle) Haversine distances
// on a spherical Earth model (mean radius 6371.0088 km) — NEVER driving
// distance or road travel time.

export const EARTH_RADIUS_KM = 6371.0088;
export const MIN_RADIUS_KM = 0.5;
export const MAX_RADIUS_KM = 50;
export const DEFAULT_RADIUS_KM = 5;

export function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

export function toDegrees(radians) {
  return (radians * 180) / Math.PI;
}

/**
 * Validates latitude and longitude pair.
 * @returns {{ ok: boolean, lat?: number, lng?: number, error?: string }}
 */
export function validateCoordinates(latInput, lngInput) {
  if (latInput === undefined || latInput === null || latInput === '') {
    return { ok: false, error: 'Latitude ("lat") is required.' };
  }
  if (lngInput === undefined || lngInput === null || lngInput === '') {
    return { ok: false, error: 'Longitude ("lng") is required.' };
  }

  const lat = Number(latInput);
  const lng = Number(lngInput);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: false, error: 'Coordinates must be valid finite decimal numbers.' };
  }
  if (lat < -90 || lat > 90) {
    return { ok: false, error: 'Latitude must be between -90 and 90 degrees.' };
  }
  if (lng < -180 || lng > 180) {
    return { ok: false, error: 'Longitude must be between -180 and 180 degrees.' };
  }
  return { ok: true, lat, lng };
}

/**
 * Validates search radius in kilometers.
 * @returns {{ ok: boolean, radiusKm?: number, error?: string }}
 */
export function validateRadiusKm(radiusInput, defaultKm = DEFAULT_RADIUS_KM) {
  if (radiusInput === undefined || radiusInput === null || radiusInput === '') {
    return { ok: true, radiusKm: defaultKm };
  }
  const radiusKm = Number(radiusInput);
  if (!Number.isFinite(radiusKm)) {
    return { ok: false, error: 'Radius ("radiusKm") must be a valid number.' };
  }
  if (radiusKm < MIN_RADIUS_KM || radiusKm > MAX_RADIUS_KM) {
    return {
      ok: false,
      error: `Radius must be between ${MIN_RADIUS_KM} km and ${MAX_RADIUS_KM} km.`,
    };
  }
  return { ok: true, radiusKm: Math.round(radiusKm * 100) / 100 };
}

/**
 * Computes straight-line (great-circle) distance in kilometers using the
 * Haversine formula.
 */
export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const c1 = validateCoordinates(lat1, lng1);
  const c2 = validateCoordinates(lat2, lng2);
  if (!c1.ok || !c2.ok) {
    throw new RangeError(c1.error || c2.error || 'Invalid coordinates');
  }

  const dLat = toRadians(c2.lat - c1.lat);
  const dLng = toRadians(c2.lng - c1.lng);
  const phi1 = toRadians(c1.lat);
  const phi2 = toRadians(c2.lat);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);

  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(phi1) * Math.cos(phi2) * sinHalfLng * sinHalfLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return EARTH_RADIUS_KM * c;
}

/**
 * Computes an approximate geographic bounding box for a circle of radiusKm.
 */
export function computeBoundingBox(lat, lng, radiusKm) {
  const latDelta = toDegrees(radiusKm / EARTH_RADIUS_KM);
  const cosLat = Math.max(0.01, Math.cos(toRadians(lat)));
  const lngDelta = toDegrees(radiusKm / (EARTH_RADIUS_KM * cosLat));

  return {
    south: Math.max(-90, lat - latDelta),
    north: Math.min(90, lat + latDelta),
    west: Math.max(-180, lng - lngDelta),
    east: Math.min(180, lng + lngDelta),
  };
}

/**
 * Filters and sorts facilities within radiusKm by ascending straight-line
 * Haversine distance. Attaches explicit distance metadata to every item.
 */
export function filterAndSortByRadius(facilities, originLat, originLng, radiusKm) {
  const originCheck = validateCoordinates(originLat, originLng);
  if (!originCheck.ok) {
    throw new RangeError(originCheck.error);
  }
  const radiusCheck = validateRadiusKm(radiusKm);
  if (!radiusCheck.ok) {
    throw new RangeError(radiusCheck.error);
  }

  const enriched = [];
  for (const item of facilities || []) {
    const fLat = Number(item?.latitude);
    const fLng = Number(item?.longitude);
    if (!Number.isFinite(fLat) || !Number.isFinite(fLng)) continue;

    const distKm = haversineDistanceKm(originCheck.lat, originCheck.lng, fLat, fLng);
    if (distKm <= radiusCheck.radiusKm) {
      enriched.push({
        ...item,
        distanceKm: Math.round(distKm * 1000) / 1000,
        distanceMeters: Math.round(distKm * 1000),
        distanceType: 'straight_line_haversine',
      });
    }
  }

  enriched.sort((a, b) => a.distanceKm - b.distanceKm);
  return enriched;
}

/**
 * Builds a valid RFC 7946 GeoJSON FeatureCollection representing the circular
 * search radius boundary around (lat, lng) for deck.gl GeoJsonLayer rendering.
 */
export function buildRadiusGeoJson(lat, lng, radiusKm, steps = 64) {
  const ring = [];
  const angularDistance = radiusKm / EARTH_RADIUS_KM;
  const latRad = toRadians(lat);
  const lngRad = toRadians(lng);

  for (let i = 0; i <= steps; i += 1) {
    const bearing = (2 * Math.PI * i) / steps;
    const destLat = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing)
    );
    const destLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(destLat)
      );
    ring.push([
      Math.round(toDegrees(destLng) * 1e6) / 1e6,
      Math.round(toDegrees(destLat) * 1e6) / 1e6,
    ]);
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          featureType: 'search_radius_boundary',
          radiusKm,
          areaKm2: Math.round(Math.PI * radiusKm * radiusKm * 100) / 100,
          distanceType: 'straight_line_haversine',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      },
    ],
  };
}
