// src/components/pharmacy/ocr/PrescriptionUploadPanel.jsx
//
// Secure prescription image/PDF upload panel with drag-and-drop, client-side
// validation, real XHR upload progress reporting, and duplicate upload handling.

import React, { useRef, useState } from 'react';
import {
  OCR_MAX_FILE_SIZE_MB,
  validateUploadFile,
  deriveUploadSource,
  uploadPrescriptionWithProgress,
} from '../../../api/pharmacyOcr.js';

export default function PrescriptionUploadPanel({
  onUploadComplete,
  onSelectExistingUpload,
  disabled = false,
}) {
  const inputRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadSource, setUploadSource] = useState('image');
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(null); // { percentage, stage }
  const [error, setError] = useState(null);
  const [duplicateInfo, setDuplicateInfo] = useState(null);

  const handleFileSelection = (file) => {
    setError(null);
    setDuplicateInfo(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const derived = deriveUploadSource(file);
    const check = validateUploadFile(file, { uploadSource: derived });
    if (!check.ok) {
      setSelectedFile(null);
      setError(check.error);
      return;
    }
    setUploadSource(derived);
    setSelectedFile(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (disabled || isUploading) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileSelection(file);
  };

  const handleUpload = async () => {
    if (!selectedFile || isUploading) return;
    setError(null);
    setDuplicateInfo(null);
    setIsUploading(true);
    setProgress({ percentage: 0, stage: 'uploading' });

    try {
      const result = await uploadPrescriptionWithProgress(selectedFile, {
        uploadSource,
        onProgress: (p) => setProgress(p),
      });
      setSelectedFile(null);
      if (inputRef.current) inputRef.current.value = '';
      if (typeof onUploadComplete === 'function') {
        onUploadComplete(result);
      }
    } catch (err) {
      if (err.code === 'DUPLICATE_UPLOAD' && err.details?.existingUploadId) {
        setDuplicateInfo({
          message: err.message,
          existingUploadId: err.details.existingUploadId,
          existingFilename: err.details.existingFilename,
        });
      } else {
        setError(err.message || 'Failed to upload and process prescription.');
      }
    } finally {
      setIsUploading(false);
      setProgress(null);
    }
  };

  return (
    <section
      aria-label="Prescription image upload"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Upload Prescription Document
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            JPG, PNG, WEBP, or PDF up to {OCR_MAX_FILE_SIZE_MB} MB. Stored in private access-controlled storage.
          </p>
        </div>
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
          Private OCR Pipeline
        </span>
      </div>

      {/* Dropzone */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Drop prescription file here or press Enter to browse"
        onClick={() => !isUploading && !disabled && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isUploading && !disabled) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isUploading && !disabled) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors cursor-pointer ${
          isDragOver
            ? 'border-[#2A7D75] bg-[#2A7D75]/5'
            : 'border-slate-300 dark:border-slate-700 hover:border-[#2A7D75]/70 bg-slate-50/70 dark:bg-slate-800/40'
        } ${isUploading || disabled ? 'opacity-60 pointer-events-none' : ''}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          className="hidden"
          onChange={(e) => handleFileSelection(e.target.files?.[0] || null)}
        />
        <div className="mx-auto w-10 h-10 rounded-lg bg-[#2A7D75]/10 text-[#2A7D75] flex items-center justify-center mb-2">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.8}
              d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
            />
          </svg>
        </div>
        {selectedFile ? (
          <div>
            <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
              {selectedFile.name}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {(selectedFile.size / 1024).toFixed(1)} KB · {selectedFile.type || 'Unknown type'}
            </p>
          </div>
        ) : (
          <div>
            <p className="text-sm font-semibold text-[#0B192C] dark:text-slate-100">
              Drag and drop a prescription scan, or click to select
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Original document is preserved unaltered; preprocessing runs on a derived copy.
            </p>
          </div>
        )}
      </div>

      {/* Controls row */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="ocr-upload-source" className="font-medium text-slate-600 dark:text-slate-300">
            Source:
          </label>
          <select
            id="ocr-upload-source"
            value={uploadSource}
            onChange={(e) => setUploadSource(e.target.value)}
            disabled={isUploading || selectedFile?.type === 'application/pdf'}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-[#0B192C] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
          >
            <option value="image">Scanned Image</option>
            <option value="camera">Camera Capture</option>
            <option value="pdf">PDF Document</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          {selectedFile && !isUploading && (
            <button
              type="button"
              onClick={() => {
                setSelectedFile(null);
                setError(null);
                if (inputRef.current) inputRef.current.value = '';
              }}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={handleUpload}
            disabled={!selectedFile || isUploading || disabled}
            className="px-4 py-2 rounded-lg bg-[#2A7D75] hover:bg-[#236962] disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors"
          >
            {isUploading
              ? progress?.stage === 'processing'
                ? 'Running OCR & Medicine Matching...'
                : `Uploading (${progress?.percentage ?? 0}%)...`
              : 'Upload & Process Prescription'}
          </button>
        </div>
      </div>

      {/* Real upload progress indicator */}
      {isUploading && progress && (
        <div className="mt-3" role="status" aria-live="polite">
          <div className="flex justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1 tabular-nums">
            <span>
              {progress.stage === 'processing'
                ? 'Validating, preprocessing, running OCR & catalogue matching...'
                : 'Uploading document to private storage...'}
            </span>
            <span>{progress.percentage}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-[#2A7D75] transition-all duration-150"
              style={{ width: `${progress.percentage}%` }}
            />
          </div>
        </div>
      )}

      {/* Validation / Upload error */}
      {error && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium"
        >
          {error}
        </div>
      )}

      {/* Duplicate upload banner */}
      {duplicateInfo && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="text-xs text-amber-900 dark:text-amber-200">
            <p className="font-semibold">Duplicate Prescription Detected</p>
            <p className="mt-0.5">{duplicateInfo.message}</p>
          </div>
          {typeof onSelectExistingUpload === 'function' && (
            <button
              type="button"
              onClick={() => onSelectExistingUpload(duplicateInfo.existingUploadId)}
              className="px-3 py-1.5 rounded-lg bg-[#0B192C] text-white text-xs font-semibold hover:bg-slate-800 transition-colors"
            >
              Open Existing Record
            </button>
          )}
        </div>
      )}
    </section>
  );
}
