// src/components/pharmacy/ocr/ExtractedPrescriptionDetails.jsx
//
// Displays structured OCR extraction while explicitly separating:
//   1. Raw verbatim OCR text (immutable machine output)
//   2. Normalized text & structured clinical metadata
//   3. Per-medicine OCR-extracted fields with missing-value highlights and field confidence

import React, { useState } from 'react';
import ConfidenceIndicator from './ConfidenceIndicator.jsx';

function MetadataCell({ label, field }) {
  const value = field?.value;
  const pct =
    typeof field?.confidence === 'number' ? Math.round(field.confidence * 100) : null;

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-2.5">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {label}
        </span>
        {value ? (
          <ConfidenceIndicator percentage={pct} type="field" compact />
        ) : (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300">
            Not stated
          </span>
        )}
      </div>
      <p
        className={`text-xs font-semibold mt-1 break-words ${
          value ? 'text-[#0B192C] dark:text-white' : 'text-slate-400 italic'
        }`}
      >
        {value || 'Not explicitly present in OCR text'}
      </p>
    </div>
  );
}

export default function ExtractedPrescriptionDetails({
  upload,
  extraction,
  confidenceSummary,
}) {
  const [textTab, setTextTab] = useState('structured'); // 'structured' | 'raw' | 'normalized'

  if (!extraction && !upload?.rawOcrText) {
    return null;
  }

  const medicines = extraction?.medicines || [];
  const warnings = extraction?.extractionWarnings || [];
  const unreadable = extraction?.unreadableSegments || [];
  const perMedConf = confidenceSummary?.perMedicine || [];

  return (
    <section
      aria-label="Extracted prescription details"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Extracted Prescription Details
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Machine-extracted OCR values strictly separated from catalogue matches and pharmacist edits.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800">
          {[
            { id: 'structured', label: 'Structured Fields' },
            { id: 'raw', label: 'Raw OCR Text' },
            { id: 'normalized', label: 'Normalized Text' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTextTab(tab.id)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                textTab === tab.id
                  ? 'bg-[#0B192C] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-[#0B192C]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Extraction warnings & unreadable segments */}
      {(warnings.length > 0 || unreadable.length > 0) && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 p-3 space-y-1.5">
          <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
            Extraction Warnings &amp; Uncertain Text
          </p>
          {warnings.length > 0 && (
            <ul className="text-xs text-amber-800 dark:text-amber-300 list-disc list-inside space-y-0.5">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {unreadable.length > 0 && (
            <div className="pt-1 border-t border-amber-200/70 dark:border-amber-800/40">
              <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                Unreadable / Noisy Segments Flagged:
              </p>
              <ul className="mt-1 space-y-1">
                {unreadable.map((seg, i) => (
                  <li
                    key={i}
                    className="text-xs font-mono bg-white/80 dark:bg-slate-900/70 px-2 py-1 rounded border border-amber-200/70 dark:border-amber-800/50 text-amber-900 dark:text-amber-200"
                  >
                    Line {seg.lineNumber}: &ldquo;{seg.text}&rdquo; — {seg.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {textTab === 'raw' && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Layer 1 · Verbatim Machine OCR Text (Immutable)
            </span>
            <span className="text-[11px] text-slate-400">Never modified by normalization or edits</span>
          </div>
          <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap max-h-80 overflow-y-auto">
            {upload?.rawOcrText || extraction?.rawOcrText || '(No OCR text extracted)'}
          </pre>
        </div>
      )}

      {textTab === 'normalized' && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Layer 2 · Normalized Text (Whitespace &amp; Punctuation Cleaned)
            </span>
            <span className="text-[11px] text-slate-400">Used strictly as input to deterministic parser</span>
          </div>
          <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap max-h-80 overflow-y-auto">
            {extraction?.normalizedText || '(Empty)'}
          </pre>
        </div>
      )}

      {textTab === 'structured' && (
        <div className="space-y-4">
          {/* Document metadata grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <MetadataCell label="Patient Name" field={extraction?.patientIdentification?.name} />
            <MetadataCell label="Prescription Date" field={extraction?.prescriptionDate} />
            <MetadataCell label="Doctor Name" field={extraction?.doctorIdentification?.name} />
            <MetadataCell label="Hospital / Clinic" field={extraction?.hospitalClinic} />
            <MetadataCell label="Diagnosis" field={extraction?.diagnosis} />
            <MetadataCell label="Patient MRN / ID" field={extraction?.patientIdentification?.mrn} />
          </div>

          {/* Per-medicine OCR extracted entries */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Extracted Medicines ({medicines.length})
              </h4>
              <span className="text-[11px] text-slate-400">
                Missing values remain blank — never invented
              </span>
            </div>

            {medicines.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-4 text-center text-xs text-slate-500">
                No structured medicines were extracted from this document. Use the Pharmacist Review Editor below to enter medications manually from the original image.
              </div>
            ) : (
              <div className="space-y-2.5">
                {medicines.map((med, idx) => {
                  const fieldConf = perMedConf[idx]?.fields || {};
                  return (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/50 dark:bg-slate-800/30"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-md bg-[#0B192C] text-white text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                            {idx + 1}
                          </span>
                          <span className="text-sm font-bold text-[#0B192C] dark:text-white truncate">
                            {med.medicineName}
                          </span>
                          <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                            OCR-Extracted
                          </span>
                        </div>
                        <ConfidenceIndicator
                          label="Name"
                          percentage={fieldConf.medicineName?.percentage ?? (med.confidence ? Math.round(med.confidence * 100) : null)}
                          type="field"
                          compact
                        />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        {[
                          ['Strength', med.strength, fieldConf.strength],
                          ['Dosage Form', med.dosageForm, fieldConf.dosageForm],
                          ['Dose', med.dose || med.dosage, null],
                          ['Frequency', med.frequency, fieldConf.frequency],
                          ['Duration', med.duration, fieldConf.duration],
                          ['Route', med.route, null],
                          ['Brand / Raw', med.brandName || med.rawMedicineText, null],
                          ['Instructions', med.specialInstructions, null],
                        ].map(([k, val, fc]) => (
                          <div key={k} className="min-w-0">
                            <span className="block text-[10px] font-semibold uppercase text-slate-400">
                              {k}
                            </span>
                            <span
                              className={`block truncate font-semibold ${
                                val
                                  ? 'text-[#0B192C] dark:text-slate-100'
                                  : 'text-[#9E3C2B] dark:text-amber-400 italic font-normal'
                              }`}
                            >
                              {val || 'Missing'}
                            </span>
                            {fc && fc.percentage !== null && (
                              <span className="text-[10px] text-slate-400 tabular-nums">
                                {fc.percentage}%
                              </span>
                            )}
                          </div>
                        ))}
                      </div>

                      {med.sourceLine && (
                        <p className="mt-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/60 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                          Source line: {med.sourceLine}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
