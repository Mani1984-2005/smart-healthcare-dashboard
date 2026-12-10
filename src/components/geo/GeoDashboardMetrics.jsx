// src/components/geo/GeoDashboardMetrics.jsx
//
// Single-elevation KPI strip summarizing mapped facilities, nearest hospital,
// nearest clinic, mapped area density, and active data source transparency.

import React from 'react';

export default function GeoDashboardMetrics({
  totalFacilities = 0,
  radiusKm = 5,
  accessibility = null,
  isSyntheticDemo = false,
  providerStatus = 'live',
}) {
  const nearestHospitalKm = accessibility?.nearestHospital?.distanceKm;
  const nearestClinicKm = accessibility?.nearestClinic?.distanceKm;
  const densityPer10Km2 = accessibility?.densityPer10Km2;

  const cards = [
    {
      label: `Mapped Within ${radiusKm} km`,
      value: String(totalFacilities),
      sub: `${accessibility?.countsByCategory?.hospital ?? 0} hospitals · ${
        accessibility?.countsByCategory?.pharmacy ?? 0
      } pharmacies`,
      accent: 'text-[#0B192C] dark:text-white',
    },
    {
      label: 'Nearest Mapped Hospital',
      value:
        typeof nearestHospitalKm === 'number'
          ? `${nearestHospitalKm.toFixed(2)} km`
          : 'None in radius',
      sub: accessibility?.nearestHospital?.name || 'Straight-line distance',
      accent: 'text-[#2A7D75] dark:text-teal-300',
    },
    {
      label: 'Nearest Mapped Clinic',
      value:
        typeof nearestClinicKm === 'number'
          ? `${nearestClinicKm.toFixed(2)} km`
          : 'None in radius',
      sub: accessibility?.nearestClinic?.name || 'Straight-line distance',
      accent: 'text-[#0B192C] dark:text-white',
    },
    {
      label: 'Mapped Density / 10 km²',
      value: typeof densityPer10Km2 === 'number' ? String(densityPer10Km2) : '—',
      sub: isSyntheticDemo
        ? 'Synthetic Demo Data'
        : providerStatus === 'live'
        ? 'Live OpenStreetMap Overpass'
        : 'Provider Degraded',
      accent: isSyntheticDemo ? 'text-[#C85A46]' : 'text-[#2A7D75] dark:text-teal-300',
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
      {cards.map((card) => (
        <div
          key={card.label}
          className="frost-panel rounded-2xl px-4 py-3.5 flex flex-col justify-between"
        >
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {card.label}
          </div>
          <div className={`text-xl font-bold font-mono tabular-nums mt-1 ${card.accent}`}>
            {card.value}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
            {card.sub}
          </div>
        </div>
      ))}
    </div>
  );
}
