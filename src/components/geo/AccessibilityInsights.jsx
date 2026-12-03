// src/components/geo/AccessibilityInsights.jsx
//
// Defensible geographic healthcare accessibility analytics panel.
// Displays nearest mapped hospital/clinic/pharmacy/emergency listings,
// category distribution, distance-band breakdown, mapped facility density,
// preliminary coverage indicator, and explicit methodology & limitations.

import React from 'react';
import { Info, MapPin, ShieldAlert } from 'lucide-react';
import {
  CATEGORY_COLOR_MAP,
  formatStraightLineDistance,
} from '../../api/geoIntelligence.js';

export default function AccessibilityInsights({
  accessibility = null,
  onSelectFacilityById,
  isLoading = false,
}) {
  if (isLoading && !accessibility) {
    return (
      <section className="frost-panel rounded-2xl p-5 animate-pulse space-y-3">
        <div className="h-4 w-56 bg-slate-200 dark:bg-slate-800 rounded" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-24 bg-slate-100 dark:bg-slate-800/70 rounded-xl" />
          <div className="h-24 bg-slate-100 dark:bg-slate-800/70 rounded-xl" />
          <div className="h-24 bg-slate-100 dark:bg-slate-800/70 rounded-xl" />
        </div>
      </section>
    );
  }

  if (!accessibility) return null;

  const {
    nearestHospital,
    nearestClinic,
    nearestPharmacy,
    nearestEmergency,
    distribution = [],
    distanceBands = [],
    densityPerKm2 = 0,
    densityPer10Km2 = 0,
    searchAreaKm2 = 0,
    coverageIndicator,
    methodology,
    reportedBedCapacity,
  } = accessibility;

  const maxBand = Math.max(1, ...distanceBands.map((b) => b.count));

  return (
    <section
      aria-label="Healthcare geographic accessibility analysis"
      className="frost-panel rounded-2xl p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200/80 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Geographic Accessibility & Distribution Analysis
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Straight-line Haversine proximity and mapped density across{' '}
            <span className="font-mono tabular-nums font-medium text-[#0B192C] dark:text-slate-200">
              {searchAreaKm2} km²
            </span>
          </p>
        </div>
        {coverageIndicator && (
          <div className="text-xs text-right">
            <div className="font-semibold text-[#0B192C] dark:text-white">
              {coverageIndicator.label}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Preliminary geographic indicator
            </div>
          </div>
        )}
      </div>

      {/* Preliminary Coverage Disclaimer */}
      {coverageIndicator?.disclaimer && (
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/50 px-3.5 py-2.5 text-xs text-slate-700 dark:text-slate-300 flex items-start gap-2">
          <ShieldAlert size={15} className="text-[#E58A78] shrink-0 mt-0.5" />
          <span>{coverageIndicator.disclaimer}</span>
        </div>
      )}

      {/* Nearest Mapped Sites + Distribution + Distance Bands */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Column 1: Nearest Mapped Facilities */}
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold text-[#0B192C] dark:text-slate-200">
            Nearest Mapped Sites (Straight-Line)
          </h4>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {[
              { label: 'Nearest Hospital', item: nearestHospital },
              { label: 'Nearest Clinic / Doctor', item: nearestClinic },
              { label: 'Nearest Pharmacy', item: nearestPharmacy },
              { label: 'Nearest Emergency-Tagged', item: nearestEmergency },
            ].map(({ label, item }) => (
              <div key={label} className="py-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
                  {item ? (
                    <button
                      type="button"
                      onClick={() => onSelectFacilityById?.(item.id)}
                      className="text-xs font-semibold text-[#0B192C] dark:text-white hover:text-[#2A7D75] truncate block max-w-[200px] text-left"
                    >
                      {item.name}
                    </button>
                  ) : (
                    <span className="italic text-slate-400">None mapped in radius</span>
                  )}
                </div>
                <span className="font-mono tabular-nums text-xs font-semibold text-[#2A7D75] shrink-0">
                  {item ? formatStraightLineDistance(item.distanceKm).replace(' (straight-line)', '') : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Column 2: Category Distribution */}
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold text-[#0B192C] dark:text-slate-200">
            Facility Distribution by Category
          </h4>
          <div className="space-y-2">
            {distribution.map((row) => (
              <div key={row.category} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="capitalize text-slate-700 dark:text-slate-300">
                    {row.category}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
                    {row.count} ({row.percentage}%)
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.min(100, row.percentage)}%`,
                      backgroundColor: CATEGORY_COLOR_MAP[row.category] || '#2A7D75',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Column 3: Distance Bands & Density */}
        <div className="space-y-3">
          <h4 className="text-xs font-semibold text-[#0B192C] dark:text-slate-200">
            Distance Bands & Area Density
          </h4>
          <div className="space-y-2">
            {distanceBands.map((band) => (
              <div key={band.label} className="flex items-center gap-2.5 text-xs">
                <span className="w-16 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400 shrink-0">
                  {band.label}
                </span>
                <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#2A7D75]"
                    style={{ width: `${Math.round((band.count / maxBand) * 100)}%` }}
                  />
                </div>
                <span className="w-8 text-right font-mono tabular-nums font-semibold text-[#0B192C] dark:text-slate-200">
                  {band.count}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-xs">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Density / km²</div>
              <div className="font-mono tabular-nums font-bold text-[#0B192C] dark:text-white">
                {densityPerKm2}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Density / 10 km²</div>
              <div className="font-mono tabular-nums font-bold text-[#2A7D75]">
                {densityPer10Km2}
              </div>
            </div>
          </div>

          {reportedBedCapacity && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5">
              <MapPin size={12} className="text-[#2A7D75] shrink-0 mt-0.5" />
              <span>
                Explicitly tagged OSM beds: <strong className="font-mono tabular-nums">{reportedBedCapacity.totalBedsReported}</strong> across{' '}
                {reportedBedCapacity.facilitiesWithBedsReported} sites.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Methodology & Honest Limitations */}
      {methodology && (
        <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-[#0B192C] dark:text-slate-200">
            <Info size={13} className="text-[#2A7D75]" />
            <span>Calculation Methodology & Scope Limits</span>
          </div>
          <p>
            <strong>Distance:</strong> {methodology.distanceFormula}
          </p>
          <p>
            <strong>Density:</strong> {methodology.densityFormula}
          </p>
          <p>
            <strong>Limitations:</strong> {(methodology.limitations || []).join(' ')}
          </p>
        </div>
      )}
    </section>
  );
}
