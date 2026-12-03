// src/components/pharmacy/ocr/PharmacistVerificationPanel.jsx
//
// Enforces explicit pharmacist control over every dispensing handoff:
//  - OCR NEVER authorizes dispensing.
//  - Low-confidence, missing, or unmatched items require explicit pharmacist confirmation.
//  - Supports Save Corrections, Confirm & Verify Prescription, Reject Prescription (with reason),
//    and post-verification handoff to the existing Pharmacy Dispensing workflow.

import React, { useState } from 'react';

export default function PharmacistVerificationPanel({
  upload,
  draft,
  confidenceSummary,
  medicineMatching,
  onSaveCorrections,
  onVerifyPrescription,
  onRejectPrescription,
  onSendToDispensing,
  isSubmitting = false,
  actionMessage = null,
  actionError = null,
}) {
  const [confirmedUncertain, setConfirmedUncertain] = useState(false);
  const [pharmacistNote, setPharmacistNote] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  if (!upload) return null;

  const isVerified =
    upload.workflowState === 'pharmacist_verified' || upload.review?.status === 'accepted';
  const isRejected =
    upload.workflowState === 'rejected' || upload.review?.status === 'rejected';
  const isFailed = upload.status === 'ocr_failed';

  const escalationReasons = confidenceSummary?.escalationReasons || [];
  const needsExplicitConfirm =
    Boolean(upload.extraction?.hasUncertainFields) ||
    Boolean(confidenceSummary?.hasEscalations) ||
    Boolean(medicineMatching?.unmatchedCount > 0) ||
    Boolean(medicineMatching?.reviewRequiredCount > 0);

  const handleVerifyClick = () => {
    if (needsExplicitConfirm && !confirmedUncertain) return;
    onVerifyPrescription({
      confirmedUncertainFields: confirmedUncertain || !needsExplicitConfirm,
      note: pharmacistNote.trim() || null,
    });
  };

  const handleRejectClick = () => {
    if (!rejectionReason.trim()) return;
    onRejectPrescription({
      rejectionReason: rejectionReason.trim(),
    });
    setShowRejectBox(false);
  };

  return (
    <section
      aria-label="Pharmacist verification and dispensing handoff"
      className="rounded-xl border-2 border-[#0B192C]/15 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Pharmacist Verification &amp; Clinical Safety Gate
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
            OCR output is strictly advisory and never authorizes dispensing. Explicit pharmacist verification is mandatory before handing off to the dispensing workflow.
          </p>
        </div>
        <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-[#0B192C] text-white">
          Human-in-the-Loop
        </span>
      </div>

      {/* Escalation checklist */}
      {escalationReasons.length > 0 && !isVerified && !isRejected && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3">
          <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
            Items Requiring Pharmacist Inspection ({escalationReasons.length})
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-800 dark:text-amber-300 list-disc list-inside">
            {escalationReasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Already Verified Banner */}
      {isVerified && (
        <div className="rounded-lg border border-[#2A7D75]/40 bg-[#2A7D75]/10 dark:bg-[#2A7D75]/20 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-[#1F625B] dark:text-teal-200">
                Pharmacist Verified
              </p>
              <p className="text-xs text-slate-700 dark:text-slate-200 mt-0.5">
                Verified by <strong>{upload.review?.reviewer || 'Authorized Pharmacist'}</strong>
                {upload.review?.reviewedAt
                  ? ` on ${new Date(upload.review.reviewedAt).toLocaleString()}`
                  : ''}
                . Ready to open as an editable draft in the Dispensing workflow.
              </p>
            </div>
            {typeof onSendToDispensing === 'function' && (
              <button
                type="button"
                onClick={onSendToDispensing}
                className="px-4 py-2 rounded-lg bg-[#2A7D75] hover:bg-[#236962] text-white text-xs font-semibold transition-colors"
              >
                Open Verified Draft in Dispensing
              </button>
            )}
          </div>
        </div>
      )}

      {/* Already Rejected Banner */}
      {isRejected && (
        <div className="rounded-lg border border-[#E58A78]/60 bg-[#E58A78]/15 dark:bg-red-950/30 p-3.5">
          <p className="text-xs font-bold text-[#9E3C2B] dark:text-red-200">
            Prescription Rejected by Pharmacist
          </p>
          <p className="text-xs text-slate-700 dark:text-slate-200 mt-1">
            Reason: <strong>{upload.review?.rejectionReason || upload.review?.note || 'No reason recorded'}</strong>
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            Rejected prescriptions cannot be handed off to dispensing. Request a clearer prescription or prescriber clarification.
          </p>
        </div>
      )}

      {/* Active Verification Controls */}
      {!isVerified && !isRejected && !isFailed && (
        <div className="space-y-3">
          <div>
            <label
              htmlFor="pharmacist-verification-note"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Pharmacist Verification Note (optional)
            </label>
            <input
              id="pharmacist-verification-note"
              type="text"
              value={pharmacistNote}
              onChange={(e) => setPharmacistNote(e.target.value)}
              placeholder="e.g. Checked strength and frequency against original scan; confirmed patient allergy profile"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-[#0B192C] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
            />
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmedUncertain}
              onChange={(e) => setConfirmedUncertain(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#2A7D75] focus:ring-[#2A7D75]"
            />
            <span className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
              I have visually compared all extracted fields, medicine names, strengths, dosage forms, frequencies, and durations against the original prescription image, and I accept responsibility for this pharmacist verification.
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isSubmitting || (needsExplicitConfirm && !confirmedUncertain)}
              onClick={handleVerifyClick}
              className="px-4 py-2 rounded-lg bg-[#2A7D75] hover:bg-[#236962] disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors"
            >
              {isSubmitting ? 'Saving...' : 'Confirm & Verify Prescription'}
            </button>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onSaveCorrections({ note: pharmacistNote.trim() || null })}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-[#0B192C] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold transition-colors"
            >
              Save Corrections (Keep in Review)
            </button>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setShowRejectBox((v) => !v)}
              className="px-4 py-2 rounded-lg border border-[#E58A78] text-[#9E3C2B] hover:bg-[#E58A78]/10 disabled:opacity-50 text-xs font-semibold transition-colors"
            >
              Reject Prescription
            </button>
          </div>

          {showRejectBox && (
            <div className="rounded-lg border border-[#E58A78]/60 bg-[#E58A78]/10 p-3 space-y-2">
              <label
                htmlFor="pharmacist-rejection-reason"
                className="block text-xs font-bold text-[#9E3C2B]"
              >
                Mandatory Rejection Reason
              </label>
              <textarea
                id="pharmacist-rejection-reason"
                rows={2}
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Handwritten drug name illegible; missing prescriber signature; unclear dosage"
                className="w-full rounded-lg border border-[#E58A78]/60 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-[#0B192C] dark:text-slate-100 focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isSubmitting || !rejectionReason.trim()}
                  onClick={handleRejectClick}
                  className="px-3.5 py-1.5 rounded-lg bg-[#9E3C2B] hover:bg-red-800 disabled:opacity-45 text-white text-xs font-semibold"
                >
                  Confirm Rejection
                </button>
                <button
                  type="button"
                  onClick={() => setShowRejectBox(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {actionMessage && (
        <div
          role="status"
          className="rounded-lg border border-[#2A7D75]/40 bg-[#2A7D75]/10 px-3 py-2 text-xs font-medium text-[#1F625B] dark:text-teal-200"
        >
          {actionMessage}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300"
        >
          {actionError}
        </div>
      )}

      {!isVerified && (
        <p className="text-[11px] text-slate-400">
          Dispensing handoff remains locked until pharmacist verification is explicitly recorded.
          {draft?.medicines?.length ? ` (${draft.medicines.length} medicine line(s) staged for review.)` : ''}
        </p>
      )}
    </section>
  );
}
