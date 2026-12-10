// src/components/pharmacy/ocr/OCRProcessingStatus.jsx
//
// Visualizes the current Prescription OCR workflow state:
//   Uploaded -> Processing -> OCR Completed -> Review Required ->
//   Pharmacist Verified | Rejected | Processing Failed

import React from 'react';

const WORKFLOW_CONFIG = {
  uploaded: {
    label: 'Uploaded',
    stepIndex: 0,
    badgeCls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
    dotCls: 'bg-slate-500',
  },
  processing: {
    label: 'Processing',
    stepIndex: 1,
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-900/30 dark:text-sky-200 dark:border-sky-700/50',
    dotCls: 'bg-sky-500',
  },
  ocr_completed: {
    label: 'OCR Completed',
    stepIndex: 2,
    badgeCls: 'bg-teal-50 text-[#2A7D75] border-teal-200 dark:bg-teal-900/30 dark:text-teal-200 dark:border-teal-700/50',
    dotCls: 'bg-[#2A7D75]',
  },
  review_required: {
    label: 'Review Required',
    stepIndex: 3,
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-200 dark:border-amber-700/50',
    dotCls: 'bg-amber-500',
  },
  pharmacist_verified: {
    label: 'Pharmacist Verified',
    stepIndex: 4,
    badgeCls: 'bg-[#2A7D75] text-white border-[#2A7D75]',
    dotCls: 'bg-white',
  },
  rejected: {
    label: 'Rejected',
    stepIndex: 4,
    badgeCls: 'bg-[#E58A78]/20 text-[#9E3C2B] border-[#E58A78]/60 dark:bg-red-900/40 dark:text-red-200 dark:border-red-700',
    dotCls: 'bg-[#E58A78]',
  },
  processing_failed: {
    label: 'Processing Failed',
    stepIndex: 1,
    badgeCls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-900/40 dark:text-red-200 dark:border-red-700',
    dotCls: 'bg-red-600',
  },
};

const PIPELINE_STEPS = [
  { key: 'uploaded', label: 'Uploaded' },
  { key: 'processing', label: 'Preprocess & OCR' },
  { key: 'ocr_completed', label: 'Extraction & Match' },
  { key: 'review_required', label: 'Pharmacist Review' },
  { key: 'final', label: 'Verified / Rejected' },
];

export function WorkflowStatusBadge({ workflowState, workflowLabel }) {
  const cfg = WORKFLOW_CONFIG[workflowState] || WORKFLOW_CONFIG.uploaded;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold whitespace-nowrap ${cfg.badgeCls}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${cfg.dotCls}`} aria-hidden="true" />
      <span>{workflowLabel || cfg.label}</span>
    </span>
  );
}

export default function OCRProcessingStatus({
  upload,
  isUploading = false,
  uploadStage = null,
}) {
  const effectiveState = isUploading
    ? uploadStage === 'processing'
      ? 'processing'
      : 'uploaded'
    : upload?.workflowState ||
      (upload?.status === 'ocr_failed'
        ? 'processing_failed'
        : upload?.review?.status === 'rejected'
        ? 'rejected'
        : upload?.review?.status === 'accepted'
        ? 'pharmacist_verified'
        : upload?.status === 'ocr_complete'
        ? 'review_required'
        : 'uploaded');

  const cfg = WORKFLOW_CONFIG[effectiveState] || WORKFLOW_CONFIG.uploaded;
  const isFailure = effectiveState === 'processing_failed';
  const isRejected = effectiveState === 'rejected';
  const isVerified = effectiveState === 'pharmacist_verified';
  const preprocessing = upload?.preprocessing || null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Prescription Processing Pipeline
          </p>
          <p className="text-sm font-bold text-[#0B192C] dark:text-white mt-0.5">
            {upload?.originalFilename || (isUploading ? 'Uploading prescription...' : 'No active prescription')}
          </p>
        </div>
        <WorkflowStatusBadge workflowState={effectiveState} workflowLabel={upload?.workflowLabel} />
      </div>

      {/* Linear step bar */}
      <ol className="grid grid-cols-5 gap-2" aria-label="OCR workflow stages">
        {PIPELINE_STEPS.map((step, idx) => {
          const completed = !isFailure && idx < cfg.stepIndex;
          const active = idx === cfg.stepIndex;
          let barColor = 'bg-slate-200 dark:bg-slate-700';
          let textColor = 'text-slate-400 dark:text-slate-500';
          if (completed) {
            barColor = 'bg-[#2A7D75]';
            textColor = 'text-[#2A7D75] dark:text-teal-300';
          } else if (active) {
            if (isFailure || isRejected) {
              barColor = 'bg-[#E58A78]';
              textColor = 'text-[#9E3C2B] dark:text-red-300';
            } else if (isVerified) {
              barColor = 'bg-[#2A7D75]';
              textColor = 'text-[#2A7D75] dark:text-teal-300';
            } else {
              barColor = 'bg-amber-500';
              textColor = 'text-amber-700 dark:text-amber-300';
            }
          }
          return (
            <li key={step.key} className="min-w-0">
              <div className={`h-1.5 rounded-full mb-1.5 ${barColor}`} />
              <span className={`block text-[11px] font-semibold truncate ${textColor}`}>
                {step.key === 'final'
                  ? isVerified
                    ? 'Verified'
                    : isRejected
                    ? 'Rejected'
                    : 'Verification'
                  : step.label}
              </span>
            </li>
          );
        })}
      </ol>

      {/* Engine & preprocessing telemetry row */}
      {upload && (
        <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
          {upload.ocrEngine && (
            <span>
              <span className="text-slate-400">Engine:</span>{' '}
              <strong className="font-semibold text-[#0B192C] dark:text-slate-100">{upload.ocrEngine}</strong>
            </span>
          )}
          {typeof upload.ocrDurationMs === 'number' && (
            <span className="tabular-nums">
              <span className="text-slate-400">Duration:</span>{' '}
              <strong className="font-semibold">{upload.ocrDurationMs} ms</strong>
            </span>
          )}
          {preprocessing?.stepsApplied?.length > 0 && (
            <span>
              <span className="text-slate-400">Preprocessing:</span>{' '}
              <span className="font-medium">{preprocessing.stepsApplied.length} steps applied</span>
              {preprocessing.deskewAngleDeg ? ` (deskew ${preprocessing.deskewAngleDeg}°)` : ''}
            </span>
          )}
          {upload.errorMessage && (
            <span className="text-red-600 dark:text-red-400 font-medium">
              Error: {upload.errorMessage}
            </span>
          )}
        </div>
      )}

      {/* Image quality warnings from preprocessing */}
      {preprocessing?.quality?.warnings?.length > 0 && (
        <div className="mt-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-3 py-2">
          <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
            Image Quality Warnings
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-800 dark:text-amber-300 list-disc list-inside">
            {preprocessing.quality.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
