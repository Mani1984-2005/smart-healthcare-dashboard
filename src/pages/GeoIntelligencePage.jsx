// src/pages/GeoIntelligencePage.jsx
//
// MediCare Pro Phase 2 — Geo Intelligence Workspace (Leaflet 2D + deck.gl 3D).
// Composes all 11 modular geospatial components with debounced search,
// AbortController request deduplication, permission-gated geolocation,
// OpenStreetMap Overpass attribution, and clearly labelled synthetic fallback.

import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  PRESET_LOCATIONS,
  createInitialGeoFilterState,
  setCategoryFilter,
  setRadiusFilter,
  toggleLayerVisibility,
  requestUserGeolocation,
  fetchGeoFacilities,
  fetchGeoAccessibility,
  fetchGeoDensity,
  geocodePlaceQuery,
} from '../api/geoIntelligence.js';

import FacilitySearchBar from '../components/geo/FacilitySearchBar.jsx';
import FacilityCategoryFilter from '../components/geo/FacilityCategoryFilter.jsx';
import RadiusSelector from '../components/geo/RadiusSelector.jsx';
import GeoLayerControls from '../components/geo/GeoLayerControls.jsx';
import GeoDashboardMetrics from '../components/geo/GeoDashboardMetrics.jsx';
import GeoMapCanvas from '../components/geo/GeoMapCanvas.jsx';
import FacilityDetailsPanel from '../components/geo/FacilityDetailsPanel.jsx';
import AccessibilityInsights from '../components/geo/AccessibilityInsights.jsx';
import GeoMapLegend from '../components/geo/GeoMapLegend.jsx';

const Geo3DVisualization = lazy(() => import('../components/geo/Geo3DVisualization.jsx'));

const DEFAULT_ORIGIN = PRESET_LOCATIONS[0]; // Boston Medical District, US

export default function GeoIntelligencePage() {
  const [origin, setOrigin] = useState({
    latitude: DEFAULT_ORIGIN.latitude,
    longitude: DEFAULT_ORIGIN.longitude,
    label: DEFAULT_ORIGIN.label,
  });

  const [filterState, setFilterState] = useState(() => createInitialGeoFilterState());
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [facilities, setFacilities] = useState([]);
  const [searchBoundaryGeoJson, setSearchBoundaryGeoJson] = useState(null);
  const [accessibility, setAccessibility] = useState(null);
  const [densityData, setDensityData] = useState(null);
  const [selectedFacility, setSelectedFacility] = useState(null);

  const [dataMeta, setDataMeta] = useState({
    dataSource: 'openstreetmap_overpass',
    isSyntheticDemo: false,
    providerStatus: 'live',
    providerWarning: null,
    attribution: '',
  });

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [refreshToken, setRefreshToken] = useState(0);

  // Manual place geocoding state
  const [locationResults, setLocationResults] = useState([]);
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [geocodeWarning, setGeocodeWarning] = useState(null);

  // Browser geolocation state (explicit user permission only)
  const [isLocating, setIsLocating] = useState(false);
  const [geoPermissionError, setGeoPermissionError] = useState(null);

  const abortRef = useRef(null);

  // Debounce facility text filter (300ms) to avoid redundant API calls
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(filterState.searchQuery.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [filterState.searchQuery]);

  // Fetch facilities + accessibility (+ density only when 3D mode active)
  const loadGeoData = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setError(null);

    const commonParams = {
      lat: origin.latitude,
      lng: origin.longitude,
      radiusKm: filterState.radiusKm,
      category: filterState.category,
      q: debouncedQuery || undefined,
      demo: filterState.demoMode,
    };

    try {
      const requests = [
        fetchGeoFacilities(commonParams, { signal: controller.signal }),
        fetchGeoAccessibility(
          {
            lat: origin.latitude,
            lng: origin.longitude,
            radiusKm: filterState.radiusKm,
            demo: filterState.demoMode,
          },
          { signal: controller.signal }
        ),
      ];

      if (filterState.viewMode === '3d') {
        requests.push(fetchGeoDensity(commonParams, { signal: controller.signal }));
      }

      const [facRes, accRes, denRes] = await Promise.all(requests);
      if (controller.signal.aborted) return;

      const nextFacilities = Array.isArray(facRes?.facilities) ? facRes.facilities : [];
      setFacilities(nextFacilities);
      setSearchBoundaryGeoJson(facRes?.searchBoundaryGeoJson || null);
      setAccessibility(accRes || null);
      if (denRes) setDensityData(denRes);

      setDataMeta({
        dataSource: facRes?.dataSource || 'openstreetmap_overpass',
        isSyntheticDemo: Boolean(facRes?.isSyntheticDemo),
        providerStatus: facRes?.providerStatus || 'live',
        providerWarning: facRes?.providerWarning || null,
        attribution: facRes?.attribution || '',
      });

      // Keep selection if still present in filtered results
      setSelectedFacility((prev) =>
        prev ? nextFacilities.find((f) => f.id === prev.id) || null : null
      );
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setError(err?.message || 'Failed to load geospatial healthcare facilities.');
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [
    origin.latitude,
    origin.longitude,
    filterState.radiusKm,
    filterState.category,
    filterState.demoMode,
    filterState.viewMode,
    debouncedQuery,
    refreshToken,
  ]);

  useEffect(() => {
    loadGeoData();
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [loadGeoData]);

  const handleSearchLocation = async (placeQuery) => {
    setIsGeocoding(true);
    setGeocodeWarning(null);
    try {
      const res = await geocodePlaceQuery(placeQuery);
      setLocationResults(res?.locations || []);
      if (res?.providerWarning) {
        setGeocodeWarning(res.providerWarning);
      } else if ((res?.locations || []).length === 0) {
        setGeocodeWarning('No matching geographic places found. Try a broader city or district name.');
      }
    } catch (err) {
      setLocationResults([]);
      setGeocodeWarning(err?.message || 'Location lookup failed.');
    } finally {
      setIsGeocoding(false);
    }
  };

  const handleSelectLocation = (loc) => {
    setGeoPermissionError(null);
    setSelectedFacility(null);
    setOrigin({
      latitude: loc.latitude,
      longitude: loc.longitude,
      label: loc.label,
    });
  };

  const handleRequestGeolocation = async () => {
    setIsLocating(true);
    setGeoPermissionError(null);
    const result = await requestUserGeolocation();
    setIsLocating(false);

    if (!result.ok) {
      setGeoPermissionError(result.message);
      return;
    }

    setSelectedFacility(null);
    setOrigin({
      latitude: result.latitude,
      longitude: result.longitude,
      label: `Current Device Area (${result.latitude.toFixed(3)}, ${result.longitude.toFixed(3)})`,
    });
  };

  const handleSelectFacilityById = (id) => {
    const found = facilities.find((f) => f.id === id);
    if (found) setSelectedFacility(found);
  };

  const countsByCategory = useMemo(
    () => accessibility?.countsByCategory || {},
    [accessibility]
  );

  const totalUnfilteredCount = accessibility?.totalFacilities ?? facilities.length;

  return (
    <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-5 space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0B192C] dark:text-white">
            Geo Intelligence
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Interactive healthcare facility discovery, straight-line proximity analysis, and 2D/3D spatial density mapping.
          </p>
        </div>

        <div className="flex items-center gap-2.5 text-xs">
          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {origin.latitude.toFixed(4)}, {origin.longitude.toFixed(4)}
          </span>
          <button
            type="button"
            onClick={() => setRefreshToken((n) => n + 1)}
            disabled={isLoading}
            className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[#0B192C] dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Explicit Synthetic / Provider Degraded Notice Banner */}
      {(dataMeta.isSyntheticDemo || dataMeta.providerWarning) && (
        <div
          role="status"
          className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50/95 dark:bg-amber-950/45 px-4 py-3 text-xs text-amber-950 dark:text-amber-100 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">
                {dataMeta.isSyntheticDemo ? 'Synthetic Demonstration Mode Active: ' : 'Provider Notice: '}
              </span>
              <span>
                {dataMeta.providerWarning ||
                  'Displaying clearly labelled synthetic demonstration markers instead of live OpenStreetMap listings.'}
              </span>
            </div>
          </div>
          {filterState.demoMode && (
            <button
              type="button"
              onClick={() => setFilterState((prev) => ({ ...prev, demoMode: false }))}
              className="px-2.5 py-1 rounded-lg bg-[#0B192C] text-white font-semibold whitespace-nowrap shrink-0"
            >
              Switch to Live OSM
            </button>
          )}
        </div>
      )}

      {/* Search, Category, Radius & Layer Control Panel */}
      <section className="frost-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <FacilitySearchBar
          facilityQuery={filterState.searchQuery}
          onFacilityQueryChange={(val) =>
            setFilterState((prev) => ({ ...prev, searchQuery: val }))
          }
          locationLabel={origin.label}
          onSearchLocation={handleSearchLocation}
          locationResults={locationResults}
          isGeocoding={isGeocoding}
          geocodeWarning={geocodeWarning}
          onSelectLocation={handleSelectLocation}
          onRequestGeolocation={handleRequestGeolocation}
          isLocating={isLocating}
          geoPermissionError={geoPermissionError}
        />

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <FacilityCategoryFilter
            selectedCategory={filterState.category}
            onSelectCategory={(cat) =>
              setFilterState((prev) => setCategoryFilter(prev, cat))
            }
            countsByCategory={countsByCategory}
            totalCount={totalUnfilteredCount}
          />

          <RadiusSelector
            radiusKm={filterState.radiusKm}
            onChangeRadius={(r) =>
              setFilterState((prev) => setRadiusFilter(prev, r))
            }
          />
        </div>

        <GeoLayerControls
          viewMode={filterState.viewMode}
          onChangeViewMode={(mode) =>
            setFilterState((prev) => ({ ...prev, viewMode: mode }))
          }
          layers={filterState.layers}
          onToggleLayer={(key) =>
            setFilterState((prev) => ({
              ...prev,
              layers: toggleLayerVisibility(prev.layers, key),
            }))
          }
          demoMode={filterState.demoMode}
          onToggleDemoMode={(checked) =>
            setFilterState((prev) => ({ ...prev, demoMode: checked }))
          }
        />
      </section>

      {/* KPI Metrics Row */}
      <GeoDashboardMetrics
        totalFacilities={facilities.length}
        radiusKm={filterState.radiusKm}
        accessibility={accessibility}
        isSyntheticDemo={dataMeta.isSyntheticDemo}
        providerStatus={dataMeta.providerStatus}
      />

      {/* Primary Split: Interactive Map (2D Leaflet or 3D deck.gl) + Details / Nearby List */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-8 flex flex-col gap-3">
          {filterState.viewMode === '2d' ? (
            <GeoMapCanvas
              origin={origin}
              radiusKm={filterState.radiusKm}
              facilities={facilities}
              selectedFacility={selectedFacility}
              onSelectFacility={setSelectedFacility}
              isLoading={isLoading}
              error={error}
              onRetry={() => setRefreshToken((n) => n + 1)}
            />
          ) : (
            <Suspense
              fallback={
                <div className="h-[540px] w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-center text-xs font-semibold text-[#0B192C] dark:text-slate-200">
                  Loading deck.gl 3D WebGL engine...
                </div>
              }
            >
              <Geo3DVisualization
                origin={origin}
                radiusKm={filterState.radiusKm}
                facilities={facilities}
                densityData={densityData}
                searchBoundaryGeoJson={searchBoundaryGeoJson}
                layers={filterState.layers}
                selectedFacility={selectedFacility}
                onSelectFacility={setSelectedFacility}
                isLoading={isLoading}
              />
            </Suspense>
          )}

          <GeoMapLegend
            viewMode={filterState.viewMode}
            radiusKm={filterState.radiusKm}
            isSyntheticDemo={dataMeta.isSyntheticDemo}
            attribution={dataMeta.attribution}
          />
        </div>

        <div className="xl:col-span-4">
          <FacilityDetailsPanel
            selectedFacility={selectedFacility}
            onClearSelection={() => setSelectedFacility(null)}
            facilities={facilities}
            onSelectFacility={setSelectedFacility}
          />
        </div>
      </div>

      {/* Defensible Accessibility Analysis */}
      <AccessibilityInsights
        accessibility={accessibility}
        onSelectFacilityById={handleSelectFacilityById}
        isLoading={isLoading}
      />
    </div>
  );
}
