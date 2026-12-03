// src/components/geo/FacilityDetailsPanel.jsx
//
// Displays full normalized details for the selected facility with explicit
// labelling of missing OpenStreetMap fields (never fabricated), alongside
// a straight-line distance-sorted nearby facility directory.

import React from 'react';
import {
  MapPin,
  Phone,
  Globe,
  Clock,
  AlertTriangle,
  Building2,
  X,
  ExternalLink,
} from 'lucide-react';
import {
  CATEGORY_COLOR_MAP,
  formatStraightLineDistance,
} from '../../api/geoIntelligence.js';

function isSafeHttpUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export default function FacilityDetailsPanel({
  selectedFacility = null,
  onClearSelection,
  facilities = [],
  onSelectFacility,
}) {
  if (selectedFacility) {
    const catColor = CATEGORY_COLOR_MAP[selectedFacility.category] || '#2A7D75';
    const meta = selectedFacility.metadata || {};
    const safeWebsite = isSafeHttpUrl(selectedFacility.contact?.website)
      ? selectedFacility.contact.website
      : null;

    return (
      <aside
        aria-label="Selected healthcare facility details"
        className="frost-panel rounded-2xl p-5 flex flex-col h-[540px] overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200/80 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span
                aria-hidden="true"
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: catColor }}
              />
              <span className="capitalize font-semibold text-[#0B192C] dark:text-slate-200">
                {selectedFacility.category}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#2A7D75] font-semibold">
                {formatStraightLineDistance(selectedFacility.distanceKm)}
              </span>
            </div>
            <h3 className="text-base font-bold text-[#0B192C] dark:text-white mt-1 leading-snug">
              {selectedFacility.name}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClearSelection}
            aria-label="Back to nearby facilities list"
            className="p-1.5 rounded-lg text-slate-400 hover:text-[#0B192C] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Source verification notice */}
        <div
          className={`mt-3 rounded-xl px-3 py-2 text-[11px] flex items-start gap-2 ${
            selectedFacility.isSyntheticDemo
              ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
              : 'bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          <AlertTriangle size={14} className="shrink-0 mt-0.5 text-[#E58A78]" />
          <span>
            {selectedFacility.isSyntheticDemo
              ? 'Synthetic demonstration placeholder — not a real operating facility.'
              : 'OpenStreetMap community record. Operating status, emergency availability, and hours are not clinically verified; confirm directly with the facility.'}
          </span>
        </div>

        {/* Structured Details — Missing fields explicitly labelled */}
        <dl className="mt-4 space-y-3 text-xs flex-1">
          <div className="flex items-start gap-2.5">
            <MapPin size={14} className="text-[#2A7D75] shrink-0 mt-0.5" />
            <div>
              <dt className="font-semibold text-[#0B192C] dark:text-slate-200">Address & Coordinates</dt>
              <dd className="text-slate-600 dark:text-slate-300 mt-0.5">
                {selectedFacility.address || (
                  <span className="italic text-slate-400">Address not listed in source data</span>
                )}
              </dd>
              <dd className="font-mono tabular-nums text-[11px] text-slate-400 mt-0.5">
                {selectedFacility.latitude.toFixed(6)}, {selectedFacility.longitude.toFixed(6)}
              </dd>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <Building2 size={14} className="text-[#2A7D75] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <dt className="font-semibold text-[#0B192C] dark:text-slate-200">Facility Attributes</dt>
              <dd className="text-slate-600 dark:text-slate-300">
                Operator:{' '}
                {meta.operator || <span className="italic text-slate-400">Not listed</span>}
              </dd>
              <dd className="text-slate-600 dark:text-slate-300">
                Emergency Tag:{' '}
                {meta.emergencyCapable === true ? (
                  <span className="font-semibold text-[#C85A46]">Tagged Yes (OSM)</span>
                ) : meta.emergencyCapable === false ? (
                  <span>Tagged No</span>
                ) : (
                  <span className="italic text-slate-400">Not specified in source</span>
                )}
              </dd>
              <dd className="text-slate-600 dark:text-slate-300">
                Bed Capacity:{' '}
                {typeof meta.beds === 'number' ? (
                  <span className="font-mono tabular-nums font-semibold">{meta.beds} (OSM tag)</span>
                ) : (
                  <span className="italic text-slate-400">Not listed (never estimated)</span>
                )}
              </dd>
              {meta.specialty && (
                <dd className="text-slate-600 dark:text-slate-300">
                  Specialty: {meta.specialty}
                </dd>
              )}
              {meta.wheelchair && (
                <dd className="text-slate-600 dark:text-slate-300 capitalize">
                  Wheelchair access: {meta.wheelchair}
                </dd>
              )}
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <Clock size={14} className="text-[#2A7D75] shrink-0 mt-0.5" />
            <div>
              <dt className="font-semibold text-[#0B192C] dark:text-slate-200">Opening Hours</dt>
              <dd className="text-slate-600 dark:text-slate-300 mt-0.5">
                {meta.openingHours || (
                  <span className="italic text-slate-400">Not listed in source data</span>
                )}
              </dd>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <Phone size={14} className="text-[#2A7D75] shrink-0 mt-0.5" />
            <div>
              <dt className="font-semibold text-[#0B192C] dark:text-slate-200">Phone</dt>
              <dd className="text-slate-600 dark:text-slate-300 mt-0.5 font-mono tabular-nums">
                {selectedFacility.contact?.phone || (
                  <span className="font-sans italic text-slate-400">Not listed in source data</span>
                )}
              </dd>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <Globe size={14} className="text-[#2A7D75] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <dt className="font-semibold text-[#0B192C] dark:text-slate-200">Website</dt>
              <dd className="mt-0.5 truncate">
                {safeWebsite ? (
                  <a
                    href={safeWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#2A7D75] hover:underline inline-flex items-center gap-1"
                  >
                    <span className="truncate">{safeWebsite}</span>
                    <ExternalLink size={11} className="shrink-0" />
                  </a>
                ) : (
                  <span className="italic text-slate-400">Not listed in source data</span>
                )}
              </dd>
            </div>
          </div>
        </dl>

        <div className="mt-4 pt-3 border-t border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
          <div>
            Source: <span className="font-medium">{selectedFacility.attribution}</span>
          </div>
          <div>
            Distance note: Straight-line Haversine distance only (not driving distance or travel time).
          </div>
        </div>
      </aside>
    );
  }

  // Default state: Nearby Facilities sorted by ascending straight-line distance
  return (
    <aside
      aria-label="Nearby healthcare facilities list"
      className="frost-panel rounded-2xl p-4 flex flex-col h-[540px]"
    >
      <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Nearby Facilities
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Ordered by straight-line Haversine distance · Click any site to inspect
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums font-semibold text-[#2A7D75]">
          {facilities.length}
        </span>
      </div>

      {facilities.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-xs text-slate-500 dark:text-slate-400">
          <MapPin size={22} className="text-slate-300 dark:text-slate-600 mb-2" />
          <p className="font-medium text-[#0B192C] dark:text-slate-200">No facilities listed</p>
          <p className="mt-1">Adjust radius, category, or location search to discover mapped facilities.</p>
        </div>
      ) : (
        <ul className="mt-2 flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 pr-1">
          {facilities.map((facility) => {
            const catColor = CATEGORY_COLOR_MAP[facility.category] || '#2A7D75';
            return (
              <li key={facility.id}>
                <button
                  type="button"
                  onClick={() => onSelectFacility?.(facility)}
                  className="w-full text-left py-2.5 px-2 rounded-lg hover:bg-[#2A7D75]/8 dark:hover:bg-slate-800/80 transition-colors flex items-start justify-between gap-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#0B192C] dark:text-white truncate">
                      {facility.name}
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: catColor }}
                      />
                      <span className="capitalize">{facility.category}</span>
                      {facility.address && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{facility.address}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-mono tabular-nums font-semibold text-[#2A7D75]">
                      {typeof facility.distanceKm === 'number'
                        ? facility.distanceKm < 1
                          ? `${Math.round(facility.distanceKm * 1000)} m`
                          : `${facility.distanceKm.toFixed(2)} km`
                        : '—'}
                    </div>
                    <div className="text-[10px] text-slate-400">straight-line</div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
