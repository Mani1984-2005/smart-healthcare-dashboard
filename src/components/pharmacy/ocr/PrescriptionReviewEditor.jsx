// src/components/pharmacy/ocr/PrescriptionReviewEditor.jsx
//
// Editable pharmacist review form allowing structured corrections to metadata
// and each extracted medicine, manual medicine catalogue search & selection,
// match rejection, and re-running server-side catalogue matching.
// Clearly distinguishes OCR-extracted values from Pharmacist-edited values.

import React, { useEffect, useState } from 'react';
import { searchMedicineCatalogueApi } from '../../../api/pharmacyOcr.js';

const EMPTY_MED = {
  medicineName: '',
  matchedGenericName: null,
  catalogueId: null,
  strength: '',
  dosageForm: '',
  dose: '',
  frequency: '',
  duration: '',
  route: '',
  specialInstructions: '',
  matchRejected: false,
  editedByPharmacist: true,
};

export default function PrescriptionReviewEditor({
  draft,
  onChangeDraft,
  onRematch,
  isRematching = false,
  disabled = false,
}) {
  const [cataloguePickerIndex, setCataloguePickerIndex] = useState(null);
  const [catalogueQuery, setCatalogueQuery] = useState('');
  const [catalogueResults, setCatalogueResults] = useState([]);
  const [isSearchingCatalogue, setIsSearchingCatalogue] = useState(false);

  useEffect(() => {
    if (cataloguePickerIndex === null) return;
    let cancelled = false;
    setIsSearchingCatalogue(true);
    const timer = setTimeout(async () => {
      try {
        const items = await searchMedicineCatalogueApi({ q: catalogueQuery, limit: 20 });
        if (!cancelled) setCatalogueResults(items);
      } catch {
        if (!cancelled) setCatalogueResults([]);
      } finally {
        if (!cancelled) setIsSearchingCatalogue(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cataloguePickerIndex, catalogueQuery]);

  if (!draft) return null;

  const updateMeta = (key, value) => {
    onChangeDraft({
      ...draft,
      [key]: value,
    });
  };

  const updateMedicine = (index, patch) => {
    const next = (draft.medicines || []).map((med, i) =>
      i === index ? { ...med, ...patch, editedByPharmacist: true } : med
    );
    onChangeDraft({ ...draft, medicines: next });
  };

  const addMedicineRow = () => {
    onChangeDraft({
      ...draft,
      medicines: [...(draft.medicines || []), { ...EMPTY_MED }],
    });
  };

  const removeMedicineRow = (index) => {
    onChangeDraft({
      ...draft,
      medicines: (draft.medicines || []).filter((_, i) => i !== index),
    });
  };

  const applyCatalogueSelection = (index, item) => {
    updateMedicine(index, {
      medicineName: item.genericName,
      matchedGenericName: item.genericName,
      catalogueId: item.catalogueId,
      dosageForm: draft.medicines[index]?.dosageForm || item.dosageForms?.[0] || '',
      strength: draft.medicines[index]?.strength || item.commonDosages?.[0] || '',
      matchRejected: false,
    });
    setCataloguePickerIndex(null);
    setCatalogueQuery('');
  };

  const inputCls =
    'w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-[#0B192C] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40 disabled:opacity-60';
  const labelCls = 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1';

  return (
    <section
      aria-label="Pharmacist prescription review editor"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Pharmacist Review &amp; Correction Editor
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Correct extracted values, manually select a formulary catalogue medicine, or reject an invalid match. Raw OCR text remains immutable in the audit trail.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {typeof onRematch === 'function' && (
            <button
              type="button"
              onClick={onRematch}
              disabled={disabled || isRematching}
              className="px-3 py-1.5 rounded-lg border border-[#2A7D75] text-[#2A7D75] hover:bg-[#2A7D75]/10 disabled:opacity-50 text-xs font-semibold transition-colors"
            >
              {isRematching ? 'Re-matching...' : 'Re-run Catalogue Matching'}
            </button>
          )}
          <button
            type="button"
            onClick={addMedicineRow}
            disabled={disabled}
            className="px-3 py-1.5 rounded-lg bg-[#0B192C] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
          >
            + Add Medicine
          </button>
        </div>
      </div>

      {/* Metadata fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <div>
          <label htmlFor="review-patient-name" className={labelCls}>Patient Name</label>
          <input
            id="review-patient-name"
            type="text"
            disabled={disabled}
            value={draft.patientName || ''}
            onChange={(e) => updateMeta('patientName', e.target.value)}
            placeholder="Enter verified patient name"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="review-rx-date" className={labelCls}>Prescription Date</label>
          <input
            id="review-rx-date"
            type="text"
            disabled={disabled}
            value={draft.prescriptionDate || ''}
            onChange={(e) => updateMeta('prescriptionDate', e.target.value)}
            placeholder="YYYY-MM-DD"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="review-doctor-name" className={labelCls}>Prescribing Doctor</label>
          <input
            id="review-doctor-name"
            type="text"
            disabled={disabled}
            value={draft.doctorName || ''}
            onChange={(e) => updateMeta('doctorName', e.target.value)}
            placeholder="Dr. Name"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="review-hospital-clinic" className={labelCls}>Hospital / Clinic</label>
          <input
            id="review-hospital-clinic"
            type="text"
            disabled={disabled}
            value={draft.hospitalClinic || ''}
            onChange={(e) => updateMeta('hospitalClinic', e.target.value)}
            placeholder="Hospital or clinic name"
            className={inputCls}
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="review-diagnosis" className={labelCls}>Diagnosis / Indication</label>
          <input
            id="review-diagnosis"
            type="text"
            disabled={disabled}
            value={draft.diagnosis || ''}
            onChange={(e) => updateMeta('diagnosis', e.target.value)}
            placeholder="Verified clinical diagnosis (if stated)"
            className={inputCls}
          />
        </div>
      </div>

      {/* Editable Medicines List */}
      <div className="space-y-3">
        {(draft.medicines || []).map((med, idx) => (
          <div
            key={idx}
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[#0B192C] dark:text-white">
                  Medicine #{idx + 1}
                </span>
                <span
                  className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                    med.editedByPharmacist
                      ? 'bg-[#2A7D75]/15 text-[#1F625B]'
                      : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  {med.editedByPharmacist ? 'Pharmacist-Edited' : 'OCR-Extracted'}
                </span>
                {med.catalogueId && !med.matchRejected && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-[#2A7D75] border border-teal-200">
                    Catalogue: {med.matchedGenericName || med.catalogueId}
                  </span>
                )}
                {med.matchRejected && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#E58A78]/20 text-[#9E3C2B]">
                    Catalogue Match Rejected
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setCataloguePickerIndex(cataloguePickerIndex === idx ? null : idx);
                    setCatalogueQuery(med.medicineName || '');
                  }}
                  className="px-2.5 py-1 rounded-md border border-[#2A7D75]/40 text-[#2A7D75] hover:bg-[#2A7D75]/10 text-[11px] font-semibold disabled:opacity-50"
                >
                  Search Catalogue
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    updateMedicine(idx, {
                      matchRejected: !med.matchRejected,
                      catalogueId: med.matchRejected ? med.catalogueId : null,
                    })
                  }
                  className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 text-[11px] font-semibold disabled:opacity-50"
                >
                  {med.matchRejected ? 'Undo Reject' : 'Reject Match'}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => removeMedicineRow(idx)}
                  className="px-2 py-1 rounded-md text-[#9E3C2B] hover:bg-red-50 dark:hover:bg-red-950/30 text-[11px] font-semibold disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
            </div>

            {/* Inline Catalogue Search Popover */}
            {cataloguePickerIndex === idx && (
              <div className="rounded-lg border border-[#2A7D75]/40 bg-white dark:bg-slate-900 p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={catalogueQuery}
                    onChange={(e) => setCatalogueQuery(e.target.value)}
                    placeholder="Search formulary by generic, brand, or category..."
                    className={inputCls}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setCataloguePickerIndex(null)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600"
                  >
                    Close
                  </button>
                </div>
                <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {isSearchingCatalogue ? (
                    <p className="text-xs text-slate-400 py-2">Searching catalogue...</p>
                  ) : catalogueResults.length === 0 ? (
                    <p className="text-xs text-slate-400 py-2">No formulary matches found.</p>
                  ) : (
                    catalogueResults.map((item) => (
                      <button
                        key={item.catalogueId}
                        type="button"
                        onClick={() => applyCatalogueSelection(idx, item)}
                        className="w-full text-left py-2 px-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                      >
                        <div>
                          <span className="text-xs font-bold text-[#0B192C] dark:text-white">
                            {item.genericName}
                          </span>
                          <span className="text-[11px] text-slate-500 ml-1.5">
                            {item.brandNames?.join(', ')}
                          </span>
                          <span className="block text-[10px] text-slate-400">
                            {item.category} · {item.dosageForms?.join(', ')} · {item.commonDosages?.join(', ')}
                          </span>
                        </div>
                        <span className="text-[11px] font-semibold text-[#2A7D75] shrink-0">
                          Select
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div>
                <label className={labelCls}>Medicine Name *</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.medicineName || ''}
                  onChange={(e) => updateMedicine(idx, { medicineName: e.target.value })}
                  placeholder="Generic or brand name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Strength</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.strength || ''}
                  onChange={(e) => updateMedicine(idx, { strength: e.target.value })}
                  placeholder="e.g. 500mg"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Dosage Form</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.dosageForm || ''}
                  onChange={(e) => updateMedicine(idx, { dosageForm: e.target.value })}
                  placeholder="tablet, capsule, syrup..."
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Dose</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.dose || ''}
                  onChange={(e) => updateMedicine(idx, { dose: e.target.value })}
                  placeholder="e.g. 1 tablet"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Frequency</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.frequency || ''}
                  onChange={(e) => updateMedicine(idx, { frequency: e.target.value })}
                  placeholder="e.g. Twice daily (BD)"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Duration</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.duration || ''}
                  onChange={(e) => updateMedicine(idx, { duration: e.target.value })}
                  placeholder="e.g. 7 days"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Route</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.route || ''}
                  onChange={(e) => updateMedicine(idx, { route: e.target.value })}
                  placeholder="e.g. Oral"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Special Instructions</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={med.specialInstructions || ''}
                  onChange={(e) => updateMedicine(idx, { specialInstructions: e.target.value })}
                  placeholder="e.g. Take after food"
                  className={inputCls}
                />
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Reviewed text notes */}
      <div>
        <label htmlFor="review-verified-text" className={labelCls}>
          Pharmacist Reviewed Prescription Text
        </label>
        <textarea
          id="review-verified-text"
          rows={3}
          disabled={disabled}
          value={draft.reviewedText || ''}
          onChange={(e) => updateMeta('reviewedText', e.target.value)}
          placeholder="Verified transcription of the prescription..."
          className={`${inputCls} font-mono`}
        />
      </div>
    </section>
  );
}
