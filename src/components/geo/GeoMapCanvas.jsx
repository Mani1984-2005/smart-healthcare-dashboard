// src/components/geo/GeoMapCanvas.jsx
//
// Interactive 2D Leaflet map with OpenStreetMap tiles, straight-line radius
// circle, zoom-aware marker clustering, selected-facility highlighting,
// ResizeObserver invalidation, fullscreen toggle, and loading/empty/error states.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import {
  MapContainer,
  TileLayer,
  Circle,
  CircleMarker,
  Popup,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { Maximize2, Minimize2, RotateCcw, Plus, Minus, Loader2, MapPinOff } from 'lucide-react';
import FacilityMarker, { ClusterMarker } from './FacilityMarker.jsx';
import { buildSpatialClusters } from '../../api/geoIntelligence.js';

function MapViewportSync({ origin, radiusKm, selectedFacility, containerRef, onZoomChange }) {
  const map = useMap();

  useMapEvents({
    zoomend: () => {
      onZoomChange(map.getZoom());
    },
  });

  // Fit bounds when origin or radius changes
  useEffect(() => {
    if (!origin || !Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)) return;
    const latOffset = radiusKm / 111.32;
    const lngOffset = radiusKm / (111.32 * Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180)));
    const bounds = L.latLngBounds(
      [origin.latitude - latOffset, origin.longitude - lngOffset],
      [origin.latitude + latOffset, origin.longitude + lngOffset]
    );
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 15, animate: true });
  }, [map, origin?.latitude, origin?.longitude, radiusKm]);

  // Gently pan to selected facility if outside current bounds
  useEffect(() => {
    if (!selectedFacility) return;
    const target = L.latLng(selectedFacility.latitude, selectedFacility.longitude);
    if (!map.getBounds().contains(target)) {
      map.panTo(target, { animate: true });
    }
  }, [map, selectedFacility?.id, selectedFacility?.latitude, selectedFacility?.longitude]);

  // ResizeObserver ensures crisp tile layout on container resize or fullscreen
  useEffect(() => {
    const el = containerRef?.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [map, containerRef]);

  return null;
}

function MapToolbarControls({ origin, radiusKm, isFullscreen, onToggleFullscreen }) {
  const map = useMap();

  const handleRecenter = () => {
    if (!origin) return;
    const latOffset = radiusKm / 111.32;
    const lngOffset = radiusKm / (111.32 * Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180)));
    map.fitBounds(
      [
        [origin.latitude - latOffset, origin.longitude - lngOffset],
        [origin.latitude + latOffset, origin.longitude + lngOffset],
      ],
      { padding: [28, 28], maxZoom: 15, animate: true }
    );
  };

  return (
    <div className="leaflet-top leaflet-right pointer-events-none">
      <div className="leaflet-control m-3 flex flex-col gap-1.5 pointer-events-auto">
        <button
          type="button"
          onClick={() => map.zoomIn()}
          aria-label="Zoom in map"
          title="Zoom in"
          className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center transition-colors"
        >
          <Plus size={16} />
        </button>
        <button
          type="button"
          onClick={() => map.zoomOut()}
          aria-label="Zoom out map"
          title="Zoom out"
          className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center transition-colors"
        >
          <Minus size={16} />
        </button>
        <button
          type="button"
          onClick={handleRecenter}
          aria-label="Recenter map to search radius"
          title="Fit search radius"
          className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#2A7D75] border border-slate-200 shadow-sm flex items-center justify-center transition-colors"
        >
          <RotateCcw size={15} />
        </button>
        <button
          type="button"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? 'Exit fullscreen map' : 'Open fullscreen map'}
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center transition-colors"
        >
          {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>
    </div>
  );
}

function ClusterZoomBridge({ clusterTarget, onHandled }) {
  const map = useMap();
  useEffect(() => {
    if (!clusterTarget) return;
    map.setView(
      [clusterTarget.latitude, clusterTarget.longitude],
      Math.min(16, map.getZoom() + 2),
      { animate: true }
    );
    onHandled();
  }, [map, clusterTarget, onHandled]);
  return null;
}

export default function GeoMapCanvas({
  origin,
  radiusKm = 5,
  facilities = [],
  selectedFacility = null,
  onSelectFacility,
  isLoading = false,
  error = null,
  onRetry,
}) {
  const containerRef = useRef(null);
  const [zoom, setZoom] = useState(13);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [clusterToZoom, setClusterToZoom] = useState(null);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement && el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else {
        setIsFullscreen((prev) => !prev);
      }
    } catch {
      setIsFullscreen((prev) => !prev);
    }
  };

  const clusteredItems = useMemo(
    () => buildSpatialClusters(facilities, zoom, 25),
    [facilities, zoom]
  );

  const center = [origin?.latitude ?? 42.3398, origin?.longitude ?? -71.1038];

  return (
    <div
      ref={containerRef}
      className={`relative rounded-2xl overflow-hidden border border-slate-200/90 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 ${
        isFullscreen ? 'fixed inset-3 z-50 h-[calc(100vh-24px)]' : 'h-[540px] w-full'
      }`}
    >
      <MapContainer
        center={center}
        zoom={13}
        zoomControl={false}
        scrollWheelZoom
        className="w-full h-full z-10"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          maxZoom={19}
        />

        <MapViewportSync
          origin={origin}
          radiusKm={radiusKm}
          selectedFacility={selectedFacility}
          containerRef={containerRef}
          onZoomChange={setZoom}
        />

        <MapToolbarControls
          origin={origin}
          radiusKm={radiusKm}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
        />

        <ClusterZoomBridge
          clusterTarget={clusterToZoom}
          onHandled={() => setClusterToZoom(null)}
        />

        {/* Straight-line search radius boundary */}
        <Circle
          center={center}
          radius={radiusKm * 1000}
          pathOptions={{
            color: '#2A7D75',
            weight: 2,
            dashArray: '6 6',
            fillColor: '#2A7D75',
            fillOpacity: 0.07,
          }}
        />

        {/* Origin center pin */}
        <CircleMarker
          center={center}
          radius={7}
          pathOptions={{
            color: '#FFFFFF',
            weight: 2.5,
            fillColor: '#0B192C',
            fillOpacity: 1,
          }}
        >
          <Popup>
            <div className="text-xs text-[#0B192C]">
              <p className="font-semibold">Search Center</p>
              <p className="font-mono tabular-nums text-[11px] text-slate-500">
                {center[0].toFixed(4)}, {center[1].toFixed(4)}
              </p>
            </div>
          </Popup>
        </CircleMarker>

        {/* Clustered or individual category markers */}
        {clusteredItems.map((entry) =>
          entry.type === 'cluster' ? (
            <ClusterMarker
              key={entry.id}
              cluster={entry}
              onZoomToCluster={(c) => setClusterToZoom(c)}
            />
          ) : (
            <FacilityMarker
              key={entry.id}
              facility={entry.facility}
              isSelected={selectedFacility?.id === entry.facility.id}
              onSelect={onSelectFacility}
            />
          )
        )}
      </MapContainer>

      {/* Loading overlay */}
      {isLoading && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-30 bg-white/60 dark:bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center"
        >
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg px-4 py-3 inline-flex items-center gap-2.5 text-xs font-semibold text-[#0B192C] dark:text-white">
            <Loader2 size={16} className="animate-spin text-[#2A7D75]" />
            <span>Querying healthcare facilities in {radiusKm} km radius...</span>
          </div>
        </div>
      )}

      {/* Error overlay */}
      {!isLoading && error && (
        <div
          role="alert"
          className="absolute bottom-4 left-4 right-4 sm:right-auto sm:max-w-md z-30 rounded-xl border border-red-200 bg-white/95 dark:bg-slate-900/95 shadow-lg p-3.5 text-xs"
        >
          <p className="font-semibold text-red-700 dark:text-red-300">Unable to load facility layer</p>
          <p className="text-slate-600 dark:text-slate-300 mt-1">{error}</p>
          {typeof onRetry === 'function' && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 px-3 py-1.5 rounded-lg bg-[#0B192C] text-white font-semibold hover:bg-slate-800 transition-colors"
            >
              Retry Query
            </button>
          )}
        </div>
      )}

      {/* Empty state overlay */}
      {!isLoading && !error && facilities.length === 0 && (
        <div className="absolute bottom-4 left-4 z-30 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-lg px-4 py-3 max-w-sm text-xs flex items-start gap-2.5">
          <MapPinOff size={16} className="text-[#E58A78] shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-[#0B192C] dark:text-white">
              No mapped facilities match your filters
            </p>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              Try expanding the straight-line radius, switching category to All Facilities, or clearing your search query.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
