// src/components/geo/GeoLayerControls.jsx
//
// 2D Leaflet vs. 3D deck.gl mode switcher and individual deck.gl layer
// visibility toggles. Aggregation layers stay lightweight for normal laptops.

import React from 'react';
import { Layers, Map, Box } from 'lucide-react';

const DECK_LAYERS = [
  { key: 'scatterplot', label: 'Scatterplot', desc: 'Facility points' },
  { key: 'icons', label: 'Category Icons', desc: 'Category markers' },
  { key: 'heatmap', label: 'Heatmap', desc: 'Spatial density' },
  { key: 'hexagon', label: '3D Hexagons', desc: 'Concentration bins' },
  { key: 'columns', label: '3D Count Columns', desc: 'Mapped count per cell' },
  { key: 'geojson', label: 'Radius Boundary', desc: 'GeoJSON circle' },
];

export default function GeoLayerControls({
  viewMode = '2d',
  onChangeViewMode,
  layers = {},
  onToggleLayer,
  demoMode = false,
  onToggleDemoMode,
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200/70 dark:border-slate-800">
      {/* 2D Leaflet vs 3D deck.gl Switcher */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div
          role="group"
          aria-label="Map visualization engine"
          className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700"
        >
          <button
            type="button"
            aria-pressed={viewMode === '2d'}
            onClick={() => onChangeViewMode('2d')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              viewMode === '2d'
                ? 'bg-[#2A7D75] text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white'
            }`}
          >
            <Map size={13} />
            <span>2D Interactive (Leaflet)</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === '3d'}
            onClick={() => onChangeViewMode('3d')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              viewMode === '3d'
                ? 'bg-[#0B192C] text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-[#0B192C] dark:hover:text-white'
            }`}
          >
            <Box size={13} />
            <span>3D Analytics (deck.gl)</span>
          </button>
        </div>

        {/* deck.gl Layer Toggles */}
        {viewMode === '3d' && (
          <div
            role="group"
            aria-label="deck.gl visualization layers"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 mr-0.5">
              <Layers size={13} />
              Layers:
            </span>
            {DECK_LAYERS.map((layer) => {
              const active = Boolean(layers[layer.key]);
              return (
                <button
                  key={layer.key}
                  type="button"
                  aria-pressed={active}
                  title={layer.desc}
                  onClick={() => onToggleLayer(layer.key)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors border ${
                    active
                      ? 'border-[#2A7D75] bg-[#2A7D75]/12 text-[#1D5E58] dark:text-teal-200 font-semibold'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                  }`}
                >
                  {layer.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Explicit Offline Demonstration Mode Toggle */}
      <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none whitespace-nowrap">
        <input
          type="checkbox"
          checked={demoMode}
          onChange={(e) => onToggleDemoMode(e.target.checked)}
          className="rounded border-slate-300 text-[#2A7D75] focus:ring-[#2A7D75]"
        />
        <span>Synthetic Demo Mode</span>
      </label>
    </div>
  );
}
