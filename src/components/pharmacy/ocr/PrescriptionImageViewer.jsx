// src/components/pharmacy/ocr/PrescriptionImageViewer.jsx
//
// Interactive clinical document viewer for inspecting original uploaded
// prescription images and PDFs. Loads strictly from the authenticated API
// document endpoint (`/api/prescription-uploads/:id/document`) — never from
// public static `/uploads/` URLs.

import React, { useState } from 'react';
import { prescriptionDocumentUrl } from '../../../api/pharmacyOcr.js';

export default function PrescriptionImageViewer({ upload }) {
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [loadError, setLoadError] = useState(false);

  if (!upload?.id) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
        <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
          No Prescription Selected
        </p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
          Upload a prescription image or select a record from history to inspect the original scan alongside OCR results.
        </p>
      </div>
    );
  }

  const docUrl = prescriptionDocumentUrl(upload.id);
  const isPdf = upload.mimeType === 'application/pdf';

  const zoomOut = () => setZoom((z) => Math.max(50, z - 25));
  const zoomIn = () => setZoom((z) => Math.min(300, z + 25));
  const resetView = () => {
    setZoom(100);
    setRotation(0);
  };
  const rotateLeft = () => setRotation((r) => (r - 90 + 360) % 360);
  const rotateRight = () => setRotation((r) => (r + 90) % 360);

  return (
    <section
      aria-label="Original prescription document viewer"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden flex flex-col"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80">
        <div className="min-w-0">
          <p className="text-xs font-bold text-[#0B192C] dark:text-white truncate">
            Original Prescription Document
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {upload.originalFilename}
            {upload.imageWidth && upload.imageHeight
              ? ` · ${upload.imageWidth}×${upload.imageHeight}px`
              : ''}
          </p>
        </div>

        {!isPdf && (
          <div className="flex items-center gap-1" role="toolbar" aria-label="Image inspection controls">
            <button
              type="button"
              onClick={zoomOut}
              disabled={zoom <= 50}
              aria-label="Zoom out"
              className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 disabled:opacity-40"
            >
              −
            </button>
            <span className="px-2 text-xs font-mono font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              {zoom}%
            </span>
            <button
              type="button"
              onClick={zoomIn}
              disabled={zoom >= 300}
              aria-label="Zoom in"
              className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 disabled:opacity-40"
            >
              +
            </button>
            <button
              type="button"
              onClick={rotateLeft}
              aria-label="Rotate left 90 degrees"
              className="ml-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100"
            >
              ↺
            </button>
            <button
              type="button"
              onClick={rotateRight}
              aria-label="Rotate right 90 degrees"
              className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100"
            >
              ↻
            </button>
            <button
              type="button"
              onClick={resetView}
              className="ml-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100"
            >
              Reset
            </button>
          </div>
        )}
      </div>

      {/* Viewport */}
      <div className="relative bg-slate-100 dark:bg-slate-950 overflow-auto min-h-[360px] max-h-[580px] flex items-center justify-center p-4">
        {isPdf ? (
          <iframe
            title={`Prescription PDF ${upload.originalFilename}`}
            src={docUrl}
            className="w-full h-[520px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
          />
        ) : loadError ? (
          <div className="text-center p-6">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
              Preview could not be loaded
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Ensure your session is authorized to read private prescription documents.
            </p>
          </div>
        ) : (
          <div className="overflow-auto w-full h-full flex items-center justify-center">
            <img
              key={upload.id}
              src={docUrl}
              alt={`Original uploaded prescription: ${upload.originalFilename}`}
              onError={() => setLoadError(true)}
              style={{
                width: `${zoom}%`,
                maxWidth: 'none',
                transform: `rotate(${rotation}deg)`,
                transition: 'transform 150ms ease',
              }}
              className="rounded-lg shadow-sm border border-slate-200 dark:border-slate-800 object-contain bg-white"
            />
          </div>
        )}
      </div>

      <div className="px-4 py-2 bg-slate-50 dark:bg-slate-900/70 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span>Original document preserved unaltered for clinical verification.</span>
        <a
          href={docUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-[#2A7D75] hover:underline"
        >
          Open in new tab
        </a>
      </div>
    </section>
  );
}
