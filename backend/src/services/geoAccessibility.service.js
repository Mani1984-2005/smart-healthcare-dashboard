// backend/src/services/geoAccessibility.service.js
//
// Defensible geographic accessibility and spatial density analytics.
//
// Scientific & Clinical Honesty Guardrails:
// - All distances are straight-line Haversine distances (never road travel times).
// - Density is expressed strictly as mapped facilities per km^2 of the search circle.
// - Coverage indicators are labelled explicitly as preliminary geographic
//   indicators based solely on mapped listings — NEVER proof of population-level
//   underserved status or emergency response time guarantees.

import { buildRadiusGeoJson } from './geoDistance.service.js';

const TRACKED_CATEGORIES = [
  'hospital',
  'clinic',
  'doctors',
  'pharmacy',
  'laboratory',
  'emergency',
];

/**
 * Computes defensible geographic accessibility metrics from already-filtered
 * straight-line-distance-sorted facilities within radiusKm.
 */
export function computeAccessibilityMetrics({
  facilities = [],
  origin,
  radiusKm,
  isSyntheticDemo = false,
}) {
  const areaKm2 = Math.PI * radiusKm * radiusKm;
  const roundedAreaKm2 = Math.round(areaKm2 * 100) / 100;

  const countsByCategory = {
    hospital: 0,
    clinic: 0,
    doctors: 0,
    pharmacy: 0,
    laboratory: 0,
    emergency: 0,
  };

  let nearestHospital = null;
  let nearestClinic = null;
  let nearestPharmacy = null;
  let nearestEmergency = null;
  let totalBedsReported = 0;
  let facilitiesWithBedsReported = 0;

  // Distance bands (straight-line km)
  const distanceBands = [
    { label: '0–2 km', minKm: 0, maxKm: 2, count: 0 },
    { label: '2–5 km', minKm: 2, maxKm: 5, count: 0 },
    { label: '5–10 km', minKm: 5, maxKm: 10, count: 0 },
    { label: '10+ km', minKm: 10, maxKm: Infinity, count: 0 },
  ];

  const sorted = [...facilities].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));

  for (const f of sorted) {
    if (f.category && Object.prototype.hasOwnProperty.call(countsByCategory, f.category)) {
      countsByCategory[f.category] += 1;
    }

    if (
      !nearestHospital &&
      f.category === 'hospital'
    ) {
      nearestHospital = {
        id: f.id,
        name: f.name,
        distanceKm: f.distanceKm,
        distanceType: 'straight_line_haversine',
        latitude: f.latitude,
        longitude: f.longitude,
        emergencyCapable: f.metadata?.emergencyCapable ?? null,
      };
    }

    if (
      !nearestClinic &&
      (f.category === 'clinic' || f.category === 'doctors')
    ) {
      nearestClinic = {
        id: f.id,
        name: f.name,
        category: f.category,
        distanceKm: f.distanceKm,
        distanceType: 'straight_line_haversine',
        latitude: f.latitude,
        longitude: f.longitude,
      };
    }

    if (!nearestPharmacy && f.category === 'pharmacy') {
      nearestPharmacy = {
        id: f.id,
        name: f.name,
        distanceKm: f.distanceKm,
        distanceType: 'straight_line_haversine',
      };
    }

    if (
      !nearestEmergency &&
      (f.category === 'emergency' || f.metadata?.emergencyCapable === true)
    ) {
      nearestEmergency = {
        id: f.id,
        name: f.name,
        category: f.category,
        distanceKm: f.distanceKm,
        distanceType: 'straight_line_haversine',
      };
    }

    if (typeof f.metadata?.beds === 'number' && f.metadata.beds > 0) {
      totalBedsReported += f.metadata.beds;
      facilitiesWithBedsReported += 1;
    }

    const d = typeof f.distanceKm === 'number' ? f.distanceKm : null;
    if (d !== null) {
      const band = distanceBands.find((b) => d >= b.minKm && d < b.maxKm) || distanceBands[3];
      band.count += 1;
    }
  }

  const totalFacilities = sorted.length;
  const densityPerKm2 = areaKm2 > 0 ? Math.round((totalFacilities / areaKm2) * 1000) / 1000 : 0;
  const densityPer10Km2 = Math.round(densityPerKm2 * 10 * 100) / 100;

  // Distribution percentages by category
  const distribution = TRACKED_CATEGORIES.map((cat) => ({
    category: cat,
    count: countsByCategory[cat],
    percentage:
      totalFacilities > 0
        ? Math.round((countsByCategory[cat] / totalFacilities) * 1000) / 10
        : 0,
  }));

  // Preliminary geographic coverage indicator — explicitly NOT a population health claim
  let coverageIndicator;
  if (totalFacilities === 0) {
    coverageIndicator = {
      level: 'no_mapped_facilities',
      label: 'No Mapped Facilities in Radius',
      disclaimer:
        'Preliminary geographic indicator only: zero mapped listings appeared within the selected radius. OpenStreetMap coverage may be incomplete in this region.',
    };
  } else if (!nearestHospital && countsByCategory.clinic + countsByCategory.doctors === 0) {
    coverageIndicator = {
      level: 'limited_primary_hospital_listings',
      label: 'Preliminary Coverage Gap Indicator (No Hospital/Clinic Mapped)',
      disclaimer:
        'Preliminary geographic indicator only: no hospital or clinic appeared in mapped listings within this radius. This does not prove underserved population status without census and official registry verification.',
    };
  } else if (densityPer10Km2 < 1) {
    coverageIndicator = {
      level: 'sparse_mapped_density',
      label: 'Sparse Mapped Facility Density',
      disclaimer:
        'Preliminary geographic indicator only: fewer than 1 mapped facility per 10 km². Verify with local health registries before operational decisions.',
    };
  } else {
    coverageIndicator = {
      level: 'mapped_facilities_present',
      label: 'Mapped Facilities Present',
      disclaimer:
        'Preliminary geographic indicator only based on straight-line distance to mapped listings. Does not measure road travel time, bed availability, or population-to-provider ratios.',
    };
  }

  return {
    origin,
    radiusKm,
    searchAreaKm2: roundedAreaKm2,
    totalFacilities,
    densityPerKm2,
    densityPer10Km2,
    countsByCategory,
    distribution,
    distanceBands: distanceBands.map(({ label, count }) => ({ label, count })),
    nearestHospital,
    nearestClinic,
    nearestPharmacy,
    nearestEmergency,
    reportedBedCapacity:
      facilitiesWithBedsReported > 0
        ? {
            totalBedsReported,
            facilitiesWithBedsReported,
            note: 'Sum of explicitly tagged OSM bed counts only; facilities without bed tags are excluded (never estimated).',
          }
        : null,
    coverageIndicator,
    isSyntheticDemo,
    methodology: {
      distanceFormula: 'Great-circle Haversine formula (Earth mean radius 6,371.0088 km). Straight-line distance only — not driving distance or travel time.',
      densityFormula: 'Mapped facility count divided by circular search area (π × radiusKm²).',
      limitations: [
        'Population density and demographic demand are not modeled.',
        'Road networks, traffic, and emergency response times are not calculated.',
        'OpenStreetMap listings are community-maintained and may omit or lag behind active clinical operations.',
      ],
    },
  };
}

/**
 * Aggregates mapped facilities into spatial grid cells (~0.01 deg or scaled
 * with radius) for deck.gl HeatmapLayer, HexagonLayer, and honest 3D
 * facility-count ColumnLayer visualizations (strictly using real facility
 * counts — never invented bed capacity).
 */
export function buildSpatialDensityPayload({
  facilities = [],
  origin,
  radiusKm,
  isSyntheticDemo = false,
}) {
  // Cell resolution scales modestly with radius to keep laptops fast
  const cellStepDeg = radiusKm <= 5 ? 0.008 : radiusKm <= 15 ? 0.018 : 0.035;
  const cells = new Map();

  for (const f of facilities) {
    if (!Number.isFinite(f?.latitude) || !Number.isFinite(f?.longitude)) continue;
    const cellLatIdx = Math.floor(f.latitude / cellStepDeg);
    const cellLngIdx = Math.floor(f.longitude / cellStepDeg);
    const key = `${cellLatIdx}:${cellLngIdx}`;

    if (!cells.has(key)) {
      cells.set(key, {
        cellId: key,
        latitude: Math.round((cellLatIdx + 0.5) * cellStepDeg * 1e6) / 1e6,
        longitude: Math.round((cellLngIdx + 0.5) * cellStepDeg * 1e6) / 1e6,
        facilityCount: 0,
        hospitalCount: 0,
        clinicCount: 0,
        pharmacyCount: 0,
        laboratoryCount: 0,
        emergencyCount: 0,
        doctorsCount: 0,
      });
    }

    const cell = cells.get(key);
    cell.facilityCount += 1;
    if (f.category === 'hospital') cell.hospitalCount += 1;
    else if (f.category === 'clinic') cell.clinicCount += 1;
    else if (f.category === 'pharmacy') cell.pharmacyCount += 1;
    else if (f.category === 'laboratory') cell.laboratoryCount += 1;
    else if (f.category === 'emergency') cell.emergencyCount += 1;
    else if (f.category === 'doctors') cell.doctorsCount += 1;
  }

  const gridCells = Array.from(cells.values()).sort((a, b) => b.facilityCount - a.facilityCount);
  const maxCellCount = gridCells.length > 0 ? gridCells[0].facilityCount : 0;

  const heatmapPoints = facilities
    .filter((f) => Number.isFinite(f?.latitude) && Number.isFinite(f?.longitude))
    .map((f) => ({
      id: f.id,
      name: f.name,
      category: f.category,
      coordinates: [f.longitude, f.latitude],
      weight: 1, // Equal unweighted count per mapped facility
    }));

  const searchBoundaryGeoJson =
    origin && Number.isFinite(origin.latitude) && Number.isFinite(origin.longitude)
      ? buildRadiusGeoJson(origin.latitude, origin.longitude, radiusKm)
      : null;

  return {
    origin,
    radiusKm,
    cellResolutionDeg: cellStepDeg,
    totalPoints: heatmapPoints.length,
    cellCount: gridCells.length,
    maxCellCount,
    columnMetric: 'facilityCount',
    columnMetricNote:
      '3D column elevation represents exact count of mapped facilities per geographic cell (never fabricated bed capacity).',
    isSyntheticDemo,
    heatmapPoints,
    gridCells,
    searchBoundaryGeoJson,
  };
}
