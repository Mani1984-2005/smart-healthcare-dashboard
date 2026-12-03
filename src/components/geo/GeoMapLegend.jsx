// src/components/geo/GeoMapLegend.jsx
//
// Clean healthcare geospatial legend showing category colors, radius ring,
// active deck.gl layer note, and mandatory OpenStreetMap attribution.

import React from 'react';
import { GEO_CATEGORIES } from '../../api/geoIntelligence.js';

export default function GeoMapLegend({
  viewMode = '2d',
  radiusKm = 5,
  isSyntheticDemo = false,
  attribution,
}) {
  const legendItems = GEO_CATEGORIES.filter((c) => c.id !== 'all');

  return (
    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/85 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="font-semibold text-[#0B192C] dark:text-white">Legend</span>
        {legendItems.map((item) => (
          <span
            key={item.id}
            className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300"
          >
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: item.color }}
            />
            <span>{item.label}</span>
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <span
            aria-hidden="true"
            className="w-3 h-3 rounded-full border-2 border-dashed border-[#2A7D75] shrink-0"
          />
          <span className="tabular-nums">{radiusKm} km straight-line ring</span>
        </span>
      </div>

      <div className="text-[11px] text-slate-500 dark:text-slate-400">
        {isSyntheticDemo
          ? 'Synthetic Demonstration Mode — placeholder markers only'
          : attribution || 'Data © OpenStreetMap contributors (ODbL)'}
        {' · '}
        <span>{viewMode === '3d' ? 'deck.gl WebGL' : 'Leaflet 2D'}</span>
      </div>
    </div>
  );
}
