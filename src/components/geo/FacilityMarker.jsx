// src/components/geo/FacilityMarker.jsx
//
// Category-styled Leaflet markers, selected-facility highlight rings,
// popups rendered safely via React JSX, and zoom-in cluster markers.
// Note: L.divIcon uses strictly allowlisted static category tokens & numeric
// cluster counts — never interpolates untrusted facility strings into HTML.

import React, { useMemo } from 'react';
import L from 'leaflet';
import { Marker, Popup } from 'react-leaflet';
import {
  CATEGORY_COLOR_MAP,
  formatStraightLineDistance,
} from '../../api/geoIntelligence.js';

const CATEGORY_SYMBOL = Object.freeze({
  hospital: 'H',
  clinic: 'C',
  doctors: 'D',
  pharmacy: 'Rx',
  laboratory: 'L',
  emergency: '+',
});

const iconCache = new Map();

function getCategoryDivIcon(category, isSelected) {
  const safeCat = CATEGORY_SYMBOL[category] ? category : 'clinic';
  const cacheKey = `${safeCat}:${isSelected ? 'sel' : 'std'}`;
  if (iconCache.has(cacheKey)) return iconCache.get(cacheKey);

  const color = CATEGORY_COLOR_MAP[safeCat] || '#2A7D75';
  const symbol = CATEGORY_SYMBOL[safeCat] || 'C';
  const size = isSelected ? 34 : 26;
  const ring = isSelected
    ? 'box-shadow:0 0 0 4px rgba(229,138,120,0.45),0 4px 12px rgba(11,25,44,0.35);border:2.5px solid #FFFFFF;'
    : 'box-shadow:0 2px 8px rgba(11,25,44,0.28);border:2px solid #FFFFFF;';

  const icon = L.divIcon({
    className: 'medicare-geo-marker',
    html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${color};color:#FFFFFF;font-family:'Plus Jakarta Sans',sans-serif;font-weight:700;font-size:${
      isSelected ? 12 : 10
    }px;display:flex;align-items:center;justify-content:center;${ring}transition:transform 150ms ease;">${symbol}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });

  iconCache.set(cacheKey, icon);
  return icon;
}

function getClusterDivIcon(count) {
  const safeCount = Math.max(2, Math.min(9999, Number.parseInt(count, 10) || 2));
  const size = safeCount >= 50 ? 44 : safeCount >= 15 ? 38 : 32;

  return L.divIcon({
    className: 'medicare-geo-cluster',
    html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:#0B192C;color:#FFFFFF;border:3px solid #2A7D75;box-shadow:0 4px 12px rgba(11,25,44,0.35);font-family:'JetBrains Mono',monospace;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center;">${safeCount}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

export function ClusterMarker({ cluster, onZoomToCluster }) {
  const icon = useMemo(() => getClusterDivIcon(cluster.count), [cluster.count]);

  return (
    <Marker
      position={[cluster.latitude, cluster.longitude]}
      icon={icon}
      eventHandlers={{
        click: () => {
          if (typeof onZoomToCluster === 'function') {
            onZoomToCluster(cluster);
          }
        },
      }}
    >
      <Popup>
        <div className="min-w-[160px] text-xs text-[#0B192C]">
          <p className="font-semibold">{cluster.count} mapped facilities</p>
          <p className="text-slate-500 mt-0.5">Click cluster to zoom in and inspect individual sites.</p>
        </div>
      </Popup>
    </Marker>
  );
}

export default function FacilityMarker({
  facility,
  isSelected = false,
  onSelect,
}) {
  const icon = useMemo(
    () => getCategoryDivIcon(facility.category, isSelected),
    [facility.category, isSelected]
  );

  return (
    <Marker
      position={[facility.latitude, facility.longitude]}
      icon={icon}
      zIndexOffset={isSelected ? 1000 : 0}
      eventHandlers={{
        click: () => {
          if (typeof onSelect === 'function') {
            onSelect(facility);
          }
        },
      }}
    >
      <Popup>
        <div className="min-w-[200px] max-w-[260px] space-y-1.5 text-xs text-[#0B192C]">
          <div className="font-semibold text-sm leading-snug">{facility.name}</div>
          <div className="text-[11px] text-slate-500 capitalize">
            {facility.category}
            {' · '}
            <span className="font-mono tabular-nums text-[#2A7D75] font-medium">
              {formatStraightLineDistance(facility.distanceKm)}
            </span>
          </div>
          {facility.address ? (
            <p className="text-[11px] text-slate-600">{facility.address}</p>
          ) : (
            <p className="text-[11px] italic text-slate-400">Address not listed in source</p>
          )}
          <div className="pt-1 flex items-center justify-between border-t border-slate-100">
            <span className="text-[10px] text-slate-400">
              {facility.isSyntheticDemo ? 'Synthetic Demo' : 'OpenStreetMap'}
            </span>
            <button
              type="button"
              onClick={() => onSelect?.(facility)}
              className="text-[11px] font-semibold text-[#2A7D75] hover:underline"
            >
              Inspect details
            </button>
          </div>
        </div>
      </Popup>
    </Marker>
  );
}
