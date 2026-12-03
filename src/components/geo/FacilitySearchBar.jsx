// src/components/geo/FacilitySearchBar.jsx
//
// Combined facility name filter + manual location geocoding search +
// explicit permission-gated browser geolocation trigger.

import React, { useState } from 'react';
import { Crosshair, MapPin, Search, X, AlertCircle, Loader2 } from 'lucide-react';
import { PRESET_LOCATIONS } from '../../api/geoIntelligence.js';

export default function FacilitySearchBar({
  facilityQuery,
  onFacilityQueryChange,
  locationLabel,
  onSearchLocation,
  locationResults = [],
  isGeocoding = false,
  geocodeWarning = null,
  onSelectLocation,
  onRequestGeolocation,
  isLocating = false,
  geoPermissionError = null,
}) {
  const [placeInput, setPlaceInput] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);

  const handlePlaceSubmit = (e) => {
    e.preventDefault();
    const trimmed = placeInput.trim();
    if (trimmed.length < 2) return;
    setShowDropdown(true);
    if (typeof onSearchLocation === 'function') {
      onSearchLocation(trimmed);
    }
  };

  const handlePickLocation = (loc) => {
    setShowDropdown(false);
    setPlaceInput('');
    if (typeof onSelectLocation === 'function') {
      onSelectLocation({
        latitude: loc.latitude,
        longitude: loc.longitude,
        label: loc.displayName || loc.label,
      });
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        {/* Manual Location Search */}
        <form onSubmit={handlePlaceSubmit} className="lg:col-span-5 relative flex gap-2">
          <div className="relative flex-1 min-w-0">
            <MapPin
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[#2A7D75] pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={placeInput}
              onFocus={() => setShowDropdown(true)}
              onChange={(e) => setPlaceInput(e.target.value)}
              placeholder={`Area: ${locationLabel} — search city or district...`}
              aria-label="Search geographic location or city"
              className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#0B192C] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
            />
          </div>
          <button
            type="submit"
            disabled={isGeocoding || placeInput.trim().length < 2}
            className="h-10 px-3.5 rounded-xl bg-[#0B192C] hover:bg-slate-800 disabled:opacity-45 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            {isGeocoding ? 'Locating...' : 'Find Area'}
          </button>

          {/* Suggestions & Presets Dropdown */}
          {showDropdown && (
            <div className="absolute left-0 right-0 top-11 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-2 space-y-1">
              <div className="flex items-center justify-between px-2 py-1 border-b border-slate-100 dark:border-slate-800">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {locationResults.length > 0 ? 'Geocoder Results (OpenStreetMap)' : 'Quick Reference Areas'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowDropdown(false)}
                  aria-label="Close location suggestions"
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5"
                >
                  <X size={13} />
                </button>
              </div>

              {geocodeWarning && (
                <p className="px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-lg">
                  {geocodeWarning}
                </p>
              )}

              {locationResults.length > 0
                ? locationResults.map((loc, idx) => (
                    <button
                      key={`${loc.latitude}-${loc.longitude}-${idx}`}
                      type="button"
                      onClick={() => handlePickLocation(loc)}
                      className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-[#0B192C] dark:text-slate-100 hover:bg-[#2A7D75]/10 transition-colors flex items-start justify-between gap-2"
                    >
                      <span className="line-clamp-2">{loc.displayName}</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                        {loc.latitude.toFixed(3)}, {loc.longitude.toFixed(3)}
                      </span>
                    </button>
                  ))
                : PRESET_LOCATIONS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handlePickLocation(preset)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-[#0B192C] dark:text-slate-100 hover:bg-[#2A7D75]/10 transition-colors flex items-center justify-between gap-2"
                    >
                      <span>{preset.label}</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                        {preset.latitude.toFixed(2)}, {preset.longitude.toFixed(2)}
                      </span>
                    </button>
                  ))}
            </div>
          )}
        </form>

        {/* Facility Name Search */}
        <div className="lg:col-span-5 relative">
          <Search
            size={15}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={facilityQuery}
            onChange={(e) => onFacilityQueryChange(e.target.value)}
            placeholder="Filter mapped facilities by name, specialty, or street..."
            aria-label="Search facilities by name"
            className="w-full h-10 pl-9 pr-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#0B192C] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
          />
          {facilityQuery && (
            <button
              type="button"
              onClick={() => onFacilityQueryChange('')}
              aria-label="Clear facility search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Explicit Permission-Gated Geolocation Button */}
        <div className="lg:col-span-2 flex">
          <button
            type="button"
            onClick={onRequestGeolocation}
            disabled={isLocating}
            className="w-full h-10 px-3 rounded-xl border border-[#2A7D75]/40 bg-[#2A7D75]/10 hover:bg-[#2A7D75] hover:text-white text-[#1E615A] dark:text-teal-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
          >
            {isLocating ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Crosshair size={14} />
            )}
            <span>{isLocating ? 'Locating...' : 'Use My Location'}</span>
          </button>
        </div>
      </div>

      {/* Geolocation permission denied / unavailable message */}
      {geoPermissionError && (
        <div
          role="alert"
          className="rounded-xl border border-[#E58A78]/50 bg-[#E58A78]/10 px-3.5 py-2.5 text-xs text-[#0B192C] dark:text-slate-100 flex items-start gap-2"
        >
          <AlertCircle size={15} className="text-[#C85A46] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <span className="font-semibold">Device Location Unavailable:</span>{' '}
            <span>{geoPermissionError}</span>
          </div>
        </div>
      )}
    </div>
  );
}
