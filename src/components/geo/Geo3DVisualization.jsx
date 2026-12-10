// src/components/geo/Geo3DVisualization.jsx
//
// Dedicated deck.gl WebGL geospatial visualization workspace supporting:
// - TileLayer + BitmapLayer (OpenStreetMap basemap tiles — no Mapbox token required)
// - ScatterplotLayer (facility locations + selected-feature highlighting)
// - IconLayer (category-colored SVG icon pins + selection ring)
// - HeatmapLayer (geographic facility density)
// - HexagonLayer (3D healthcare facility concentration bins)
// - ColumnLayer (3D mapped facility counts per cell — NEVER fabricated bed capacity)
// - GeoJsonLayer (valid RFC 7946 straight-line search radius boundary)
// - Camera tilt (pitch), rotation (bearing), zoom controls, React JSX tooltips,
//   and full WebGL cleanup on unmount.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Deck } from '@deck.gl/core';
import {
  ScatterplotLayer,
  IconLayer,
  ColumnLayer,
  GeoJsonLayer,
  BitmapLayer,
} from '@deck.gl/layers';
import { HeatmapLayer, HexagonLayer } from '@deck.gl/aggregation-layers';
import { TileLayer } from '@deck.gl/geo-layers';
import {
  Compass,
  Plus,
  Minus,
  RotateCcw,
  Maximize2,
  Minimize2,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import {
  CATEGORY_RGB_MAP,
  formatStraightLineDistance,
} from '../../api/geoIntelligence.js';

// Pre-encoded crisp white teardrop SVG pin atlas tinted dynamically via mask: true
const PIN_SVG_DATA_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M32 4C19.85 4 10 13.85 10 26c0 16.5 22 34 22 34s22-17.5 22-34C54 13.85 44.15 4 32 4zm0 30a8 8 0 110-16 8 8 0 010 16z" fill="#ffffff"/></svg>'
  );

function zoomForRadius(radiusKm) {
  if (radiusKm <= 2) return 13.4;
  if (radiusKm <= 5) return 12.2;
  if (radiusKm <= 10) return 11.2;
  if (radiusKm <= 25) return 10.0;
  return 9.1;
}

export default function Geo3DVisualization({
  origin,
  radiusKm = 5,
  facilities = [],
  densityData = null,
  searchBoundaryGeoJson = null,
  layers = {},
  selectedFacility = null,
  onSelectFacility,
  isLoading = false,
}) {
  const hostRef = useRef(null);
  const canvasRef = useRef(null);
  const deckRef = useRef(null);

  const [webglError, setWebglError] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hoverInfo, setHoverInfo] = useState(null);

  const [viewState, setViewState] = useState(() => ({
    latitude: origin?.latitude ?? 42.3398,
    longitude: origin?.longitude ?? -71.1038,
    zoom: zoomForRadius(radiusKm),
    pitch: 45,
    bearing: -15,
    minZoom: 4,
    maxZoom: 18,
  }));

  // Recenter camera when origin or radius changes
  useEffect(() => {
    if (!origin || !Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)) return;
    setViewState((prev) => ({
      ...prev,
      latitude: origin.latitude,
      longitude: origin.longitude,
      zoom: zoomForRadius(radiusKm),
    }));
  }, [origin?.latitude, origin?.longitude, radiusKm]);

  const effectiveBoundary = searchBoundaryGeoJson || densityData?.searchBoundaryGeoJson || null;
  const gridCells = densityData?.gridCells || [];

  const deckLayers = useMemo(() => {
    const active = [];

    // 1. OpenStreetMap Basemap TileLayer (clean light tiles, zero Mapbox key required)
    active.push(
      new TileLayer({
        id: 'osm-basemap-tiles',
        data: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        minZoom: 0,
        maxZoom: 19,
        tileSize: 256,
        maxRequests: 6,
        renderSubLayers: (props) => {
          const { boundingBox } = props.tile;
          return new BitmapLayer(props, {
            data: null,
            image: props.data,
            bounds: [
              boundingBox[0][0],
              boundingBox[0][1],
              boundingBox[1][0],
              boundingBox[1][1],
            ],
          });
        },
      })
    );

    // 2. GeoJsonLayer — Straight-line search radius boundary
    if (layers.geojson && effectiveBoundary) {
      active.push(
        new GeoJsonLayer({
          id: 'geo-radius-boundary',
          data: effectiveBoundary,
          stroked: true,
          filled: true,
          lineWidthMinPixels: 2,
          getLineColor: [42, 125, 117, 220],
          getFillColor: [42, 125, 117, 22],
          pickable: false,
        })
      );
    }

    // 3. HeatmapLayer — Geographic facility density
    if (layers.heatmap && facilities.length > 0) {
      active.push(
        new HeatmapLayer({
          id: 'geo-facility-heatmap',
          data: facilities,
          getPosition: (d) => [d.longitude, d.latitude],
          getWeight: () => 1,
          radiusPixels: 42,
          intensity: 1.15,
          threshold: 0.05,
          colorRange: [
            [224, 242, 241, 140],
            [128, 203, 196, 180],
            [42, 125, 117, 215],
            [229, 138, 120, 235],
            [185, 78, 58, 250],
            [11, 25, 44, 255],
          ],
        })
      );
    }

    // 4. HexagonLayer — 3D healthcare facility concentration bins
    if (layers.hexagon && facilities.length > 0) {
      const hexRadiusMeters = Math.max(180, Math.round((radiusKm * 1000) / 22));
      active.push(
        new HexagonLayer({
          id: 'geo-facility-hexagons',
          data: facilities,
          getPosition: (d) => [d.longitude, d.latitude],
          radius: hexRadiusMeters,
          extruded: true,
          elevationScale: Math.max(18, radiusKm * 6),
          coverage: 0.82,
          pickable: true,
          colorRange: [
            [212, 240, 236],
            [122, 201, 193],
            [42, 125, 117],
            [229, 138, 120],
            [196, 90, 70],
            [11, 25, 44],
          ],
          onHover: (info) => {
            if (info.object) {
              setHoverInfo({
                x: info.x,
                y: info.y,
                kind: 'hexagon',
                count: info.object.points?.length ?? info.object.elevationValue ?? 0,
              });
            } else {
              setHoverInfo(null);
            }
          },
        })
      );
    }

    // 5. ColumnLayer — 3D facility count per geographic cell (strictly real counts)
    if (layers.columns && gridCells.length > 0) {
      const colRadiusMeters = Math.max(140, Math.round((radiusKm * 1000) / 28));
      active.push(
        new ColumnLayer({
          id: 'geo-facility-count-columns',
          data: gridCells,
          diskResolution: 12,
          radius: colRadiusMeters,
          extruded: true,
          pickable: true,
          elevationScale: Math.max(85, radiusKm * 22),
          getPosition: (d) => [d.longitude, d.latitude],
          getElevation: (d) => d.facilityCount,
          getFillColor: (d) =>
            d.hospitalCount > 0 ? [42, 125, 117, 225] : [229, 138, 120, 220],
          getLineColor: [11, 25, 44, 180],
          onHover: (info) => {
            if (info.object) {
              setHoverInfo({
                x: info.x,
                y: info.y,
                kind: 'column',
                cell: info.object,
              });
            } else {
              setHoverInfo(null);
            }
          },
        })
      );
    }

    // 6. ScatterplotLayer — Facility points with selected-feature highlight
    if (layers.scatterplot && facilities.length > 0) {
      active.push(
        new ScatterplotLayer({
          id: 'geo-facility-scatterplot',
          data: facilities,
          pickable: true,
          stroked: true,
          filled: true,
          radiusUnits: 'pixels',
          getPosition: (d) => [d.longitude, d.latitude],
          getRadius: (d) => (selectedFacility?.id === d.id ? 11 : 6.5),
          getFillColor: (d) => {
            if (selectedFacility?.id === d.id) return [229, 138, 120, 255];
            const rgb = CATEGORY_RGB_MAP[d.category] || [42, 125, 117];
            return [...rgb, 230];
          },
          getLineColor: (d) =>
            selectedFacility?.id === d.id ? [11, 25, 44, 255] : [255, 255, 255, 240],
          lineWidthMinPixels: 1.5,
          updateTriggers: {
            getRadius: [selectedFacility?.id],
            getFillColor: [selectedFacility?.id],
            getLineColor: [selectedFacility?.id],
          },
          onHover: (info) => {
            if (info.object) {
              setHoverInfo({ x: info.x, y: info.y, kind: 'facility', facility: info.object });
            } else {
              setHoverInfo(null);
            }
          },
          onClick: (info) => {
            if (info.object && typeof onSelectFacility === 'function') {
              onSelectFacility(info.object);
            }
          },
        })
      );
    }

    // 7. IconLayer — Category pins + emphasized selected facility marker
    if (layers.icons && facilities.length > 0) {
      active.push(
        new IconLayer({
          id: 'geo-facility-icons',
          data: facilities,
          pickable: true,
          getPosition: (d) => [d.longitude, d.latitude],
          getIcon: () => ({
            url: PIN_SVG_DATA_URI,
            width: 64,
            height: 64,
            anchorY: 60,
            mask: true,
          }),
          sizeUnits: 'pixels',
          getSize: (d) => (selectedFacility?.id === d.id ? 38 : 26),
          getColor: (d) => {
            if (selectedFacility?.id === d.id) return [229, 138, 120, 255];
            const rgb = CATEGORY_RGB_MAP[d.category] || [42, 125, 117];
            return [...rgb, 245];
          },
          updateTriggers: {
            getSize: [selectedFacility?.id],
            getColor: [selectedFacility?.id],
          },
          onHover: (info) => {
            if (info.object) {
              setHoverInfo({ x: info.x, y: info.y, kind: 'facility', facility: info.object });
            } else {
              setHoverInfo(null);
            }
          },
          onClick: (info) => {
            if (info.object && typeof onSelectFacility === 'function') {
              onSelectFacility(info.object);
            }
          },
        })
      );
    }

    return active;
  }, [
    layers.geojson,
    layers.heatmap,
    layers.hexagon,
    layers.columns,
    layers.scatterplot,
    layers.icons,
    effectiveBoundary,
    facilities,
    gridCells,
    radiusKm,
    selectedFacility?.id,
    onSelectFacility,
  ]);

  // Mount Deck instance once cleanly on canvasRef
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    try {
      const deck = new Deck({
        canvas,
        width: '100%',
        height: '100%',
        viewState,
        controller: true,
        onViewStateChange: ({ viewState: nextVs }) => {
          setViewState(nextVs);
        },
        onError: (err) => {
          setWebglError(err?.message || 'WebGL visualization encountered an error.');
        },
        layers: deckLayers,
      });
      deckRef.current = deck;
      setWebglError(null);

      return () => {
        deck.finalize();
        deckRef.current = null;
      };
    } catch (err) {
      setWebglError(
        err?.message ||
          'WebGL is unavailable on this browser/device. Switch to 2D Interactive (Leaflet) mode.'
      );
      return undefined;
    }
  }, []);

  // Push reactive props (viewState + layers) into mounted Deck instance
  useEffect(() => {
    if (deckRef.current) {
      deckRef.current.setProps({
        viewState,
        layers: deckLayers,
      });
    }
  }, [viewState, deckLayers]);

  // ResizeObserver keeps WebGL framebuffer crisp on layout or fullscreen change
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && deckRef.current) {
        deckRef.current.setProps({
          width: Math.max(100, Math.round(rect.width)),
          height: Math.max(100, Math.round(rect.height)),
        });
      }
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const adjustCamera = (delta) => {
    setViewState((prev) => ({
      ...prev,
      zoom: Math.max(4, Math.min(18, (prev.zoom ?? 12) + (delta.zoom || 0))),
      pitch: Math.max(0, Math.min(60, (prev.pitch ?? 45) + (delta.pitch || 0))),
      bearing: ((prev.bearing ?? 0) + (delta.bearing || 0) + 540) % 360 - 180,
    }));
  };

  const resetCamera = () => {
    setViewState((prev) => ({
      ...prev,
      latitude: origin?.latitude ?? prev.latitude,
      longitude: origin?.longitude ?? prev.longitude,
      zoom: zoomForRadius(radiusKm),
      pitch: 45,
      bearing: -15,
    }));
  };

  return (
    <div
      ref={hostRef}
      className={`relative rounded-2xl overflow-hidden border border-slate-200/90 dark:border-slate-800 bg-[#0B192C]/5 dark:bg-slate-950 ${
        isFullscreen ? 'fixed inset-3 z-50 h-[calc(100vh-24px)]' : 'h-[540px] w-full'
      }`}
    >
      {webglError ? (
        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-50 dark:bg-slate-900">
          <AlertTriangle size={28} className="text-[#E58A78] mb-2" />
          <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
            3D WebGL View Unavailable
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md">
            {webglError}
          </p>
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          aria-label="3D deck.gl geospatial healthcare visualization canvas"
          className="w-full h-full block cursor-grab active:cursor-grabbing"
        />
      )}

      {/* Camera Tilt, Rotation & Zoom Controls */}
      {!webglError && (
        <div className="absolute top-3 right-3 z-20 flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => adjustCamera({ zoom: 0.8 })}
            aria-label="Zoom in 3D view"
            title="Zoom in"
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center"
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            onClick={() => adjustCamera({ zoom: -0.8 })}
            aria-label="Zoom out 3D view"
            title="Zoom out"
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center"
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            onClick={() => adjustCamera({ pitch: viewState.pitch > 25 ? -45 : 45 })}
            aria-label="Toggle 3D camera tilt"
            title={`Toggle Tilt (${Math.round(viewState.pitch)}°)`}
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#2A7D75] border border-slate-200 shadow-sm flex items-center justify-center text-[10px] font-mono font-bold"
          >
            {Math.round(viewState.pitch)}°
          </button>
          <button
            type="button"
            onClick={() => adjustCamera({ bearing: 30 })}
            aria-label="Rotate camera 30 degrees"
            title="Rotate camera"
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center"
          >
            <Compass size={15} />
          </button>
          <button
            type="button"
            onClick={resetCamera}
            aria-label="Reset 3D camera"
            title="Reset camera"
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center"
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            aria-label={isFullscreen ? 'Exit fullscreen 3D view' : 'Expand 3D view'}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            className="w-9 h-9 rounded-lg bg-white/95 hover:bg-white text-[#0B192C] border border-slate-200 shadow-sm flex items-center justify-center"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      )}

      {/* Camera orientation readout + honest 3D metric caption */}
      {!webglError && (
        <div className="absolute bottom-3 left-3 z-20 rounded-xl bg-white/92 dark:bg-slate-900/92 border border-slate-200/90 dark:border-slate-700 px-3 py-2 text-[11px] text-[#0B192C] dark:text-slate-200 shadow-sm space-y-0.5 max-w-md">
          <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            Pitch {Math.round(viewState.pitch)}° · Bearing {Math.round(viewState.bearing)}° · Zoom{' '}
            {viewState.zoom.toFixed(1)}
          </div>
          {layers.columns && (
            <div className="text-[10px] text-[#2A7D75] dark:text-teal-300 font-medium">
              3D column height = exact mapped facility count per grid cell (not fabricated bed capacity).
            </div>
          )}
        </div>
      )}

      {/* Safe React JSX Hover Tooltip */}
      {hoverInfo && !webglError && (
        <div
          className="pointer-events-none absolute z-30 rounded-xl bg-[#0B192C]/95 text-white px-3 py-2 text-xs shadow-lg max-w-[240px]"
          style={{
            left: Math.min(hoverInfo.x + 14, 420),
            top: Math.max(12, hoverInfo.y - 16),
          }}
        >
          {hoverInfo.kind === 'facility' && hoverInfo.facility && (
            <>
              <div className="font-semibold leading-snug">{hoverInfo.facility.name}</div>
              <div className="text-[11px] text-teal-200 capitalize mt-0.5">
                {hoverInfo.facility.category} ·{' '}
                <span className="font-mono tabular-nums">
                  {formatStraightLineDistance(hoverInfo.facility.distanceKm)}
                </span>
              </div>
              <div className="text-[10px] text-slate-300 mt-0.5">Click to open full details</div>
            </>
          )}
          {hoverInfo.kind === 'hexagon' && (
            <>
              <div className="font-semibold">Facility Concentration Bin</div>
              <div className="text-[11px] text-teal-200 font-mono tabular-nums mt-0.5">
                {hoverInfo.count} mapped {hoverInfo.count === 1 ? 'facility' : 'facilities'}
              </div>
            </>
          )}
          {hoverInfo.kind === 'column' && hoverInfo.cell && (
            <>
              <div className="font-semibold">Grid Cell Facility Count</div>
              <div className="text-[11px] text-teal-200 font-mono tabular-nums mt-0.5">
                {hoverInfo.cell.facilityCount} mapped total ({hoverInfo.cell.hospitalCount} hospitals,{' '}
                {hoverInfo.cell.clinicCount} clinics, {hoverInfo.cell.pharmacyCount} pharmacies)
              </div>
            </>
          )}
        </div>
      )}

      {/* Loading overlay */}
      {isLoading && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-30 bg-white/55 dark:bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center"
        >
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg px-4 py-3 inline-flex items-center gap-2.5 text-xs font-semibold text-[#0B192C] dark:text-white">
            <Loader2 size={16} className="animate-spin text-[#2A7D75]" />
            <span>Updating deck.gl layers...</span>
          </div>
        </div>
      )}
    </div>
  );
}
