// src/components/geo/RadiusSelector.jsx
//
// Straight-line Haversine radius selector supporting 2 km, 5 km, 10 km, 25 km
// presets plus custom radius input (0.5–50 km).

import React, { useState, useEffect } from 'react';
import {
  RADIUS_PRESETS,
  MIN_RADIUS_KM,
  MAX_RADIUS_KM,
} from '../../api/geoIntelligence.js';

export default function RadiusSelector({ radiusKm = 5, onChangeRadius }) {
  const [customInput, setCustomInput] = useState(String(radiusKm));

  useEffect(() => {
    setCustomInput(String(radiusKm));
  }, [radiusKm]);

  const applyCustom = () => {
    const val = Number(customInput);
    if (!Number.isFinite(val)) {
      setCustomInput(String(radiusKm));
      return;
    }
    const clamped = Math.min(MAX_RADIUS_KM, Math.max(MIN_RADIUS_KM, Math.round(val * 10) / 10));
    setCustomInput(String(clamped));
    onChangeRadius(clamped);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-[#0B192C] dark:text-slate-200 whitespace-nowrap">
        Straight-Line Radius:
      </span>
      <div
        role="group"
        aria-label="Preset search radius options"
        className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80"
      >
        {RADIUS_PRESETS.map((km) => {
          const active = Number(radiusKm) === km;
          return (
            <button
              key={km}
              type="button"
              aria-pressed={active}
              onClick={() => onChangeRadius(km)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold tabular-nums whitespace-nowrap transition-colors ${
                active
                  ? 'bg-[#0B192C] text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white'
              }`}
            >
              {km} km
            </button>
          );
        })}
      </div>

      <div className="inline-flex items-center gap-1.5">
        <label htmlFor="geo-custom-radius" className="text-xs text-slate-500 dark:text-slate-400">
          Custom:
        </label>
        <input
          id="geo-custom-radius"
          type="number"
          min={MIN_RADIUS_KM}
          max={MAX_RADIUS_KM}
          step="0.5"
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          onBlur={applyCustom}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyCustom();
            }
          }}
          aria-label="Custom straight-line radius in kilometers"
          className="w-16 h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono tabular-nums text-[#0B192C] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
        />
        <span className="text-xs text-slate-500 dark:text-slate-400">km</span>
      </div>
    </div>
  );
}
