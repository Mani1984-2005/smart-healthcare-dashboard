// src/components/pharmacy/ocr/PrescriptionOcrWorkspace.jsx
//
// Integrated Pharmacy Prescription OCR & Medicine Intelligence workbench.
// Composes all 9 modular components:
//   1. PrescriptionUploadPanel
//   2. PrescriptionImageViewer
//   3. OCRProcessingStatus
//   4. ExtractedPrescriptionDetails
//   5. MedicineMatchResults
//   6. ConfidenceIndicator
//   7. PrescriptionReviewEditor
//   8. PharmacistVerificationPanel
//   9. PrescriptionProcessingHistory

import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchPrescriptionUploads,
  fetchPrescriptionUpload,
  fetchPrescriptionUploadAudit,
  submitPrescriptionUploadReview,
  rematchPrescriptionMedicines,
} from '../../../api/pharmacyOcr.js';
import PrescriptionUploadPanel from './PrescriptionUploadPanel.jsx';
import PrescriptionImageViewer from './PrescriptionImageViewer.jsx';
import OCRProcessingStatus from './OCRProcessingStatus.jsx';
import ConfidenceIndicator from './ConfidenceIndicator.jsx';
import ExtractedPrescriptionDetails from './ExtractedPrescriptionDetails.jsx';
import MedicineMatchResults from './MedicineMatchResults.jsx';
import PrescriptionReviewEditor from './PrescriptionReviewEditor.jsx';
import PharmacistVerificationPanel from './PharmacistVerificationPanel.jsx';
import PrescriptionProcessingHistory from './PrescriptionProcessingHistory.jsx';

function buildDraftFromUpload(upload) {
  if (!upload) return null;
  const extraction = upload.extraction;
  const savedReview = upload.review;
  const corrected = savedReview?.correctedFields || null;
  const matchItems = upload.medicineMatching?.items || [];

  const medicines = Array.isArray(corrected?.medicines)
    ? corrected.medicines.map((m) => ({
        medicineName: m.medicineName || '',
        matchedGenericName: m.matchedGenericName || null,
        catalogueId: m.catalogueId || null,
        strength: m.strength || '',
        dosageForm: m.dosageForm || '',
        dose: m.dose || m.dosage || '',
        frequency: m.frequency || '',
        duration: m.duration || '',
        route: m.route || '',
        specialInstructions: m.specialInstructions || '',
        matchRejected: Boolean(m.matchRejected),
        editedByPharmacist: true,
      }))
    : (extraction?.medicines || []).map((m, idx) => {
        const top = matchItems[idx]?.topCandidate || null;
        return {
          medicineName: m.medicineName || m.rawMedicineText || '',
          matchedGenericName: top?.genericName || m.matchedGenericName || null,
          catalogueId: top?.catalogueId || m.medicineId || null,
          strength: m.strength || '',
          dosageForm: m.dosageForm || '',
          dose: m.dose || m.dosage || '',
          frequency: m.frequency || '',
          duration: m.duration || '',
          route: m.route || '',
          specialInstructions: m.specialInstructions || '',
          matchRejected: false,
          editedByPharmacist: false,
        };
      });

  return {
    patientName: corrected?.patientName ?? extraction?.patientIdentification?.name?.value ?? '',
    prescriptionDate: corrected?.prescriptionDate ?? extraction?.prescriptionDate?.value ?? '',
    doctorName: corrected?.doctorName ?? extraction?.doctorIdentification?.name?.value ?? '',
    hospitalClinic: corrected?.hospitalClinic ?? extraction?.hospitalClinic?.value ?? '',
    diagnosis: corrected?.diagnosis ?? extraction?.diagnosis?.value ?? '',
    reviewedText: savedReview?.reviewedText ?? upload.rawOcrText ?? '',
    medicines,
  };
}

export default function PrescriptionOcrWorkspace({
  pharmacyInventory = [],
  onHandoffVerifiedPrescription,
}) {
  const [uploads, setUploads] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 8, total: 0, totalPages: 1 });
  const [statusFilter, setStatusFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoadingList, setIsLoadingList] = useState(false);

  const [activeUpload, setActiveUpload] = useState(null);
  const [auditEntries, setAuditEntries] = useState([]);
  const [draft, setDraft] = useState(null);
  const [selectedMatches, setSelectedMatches] = useState({});
  const [isRematching, setIsRematching] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionMessage, setActionMessage] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [loadError, setLoadError] = useState(null);

  const loadHistory = useCallback(
    async (page = 1) => {
      setIsLoadingList(true);
      setLoadError(null);
      try {
        const res = await fetchPrescriptionUploads({
          page,
          limit: 8,
          status: statusFilter || undefined,
          q: searchQuery || undefined,
        });
        setUploads(res.items || []);
        setPagination(res.pagination || { page, limit: 8, total: 0, totalPages: 1 });
      } catch (err) {
        setLoadError(err.message || 'Could not load prescription OCR history.');
      } finally {
        setIsLoadingList(false);
      }
    },
    [statusFilter, searchQuery]
  );

  useEffect(() => {
    loadHistory(1);
  }, [loadHistory]);

  const hydrateUpload = useCallback((detail) => {
    setActiveUpload(detail);
    const nextDraft = buildDraftFromUpload(detail);
    setDraft(nextDraft);

    const initialSelections = {};
    (nextDraft?.medicines || []).forEach((m, idx) => {
      if (m.matchRejected) {
        initialSelections[idx] = { rejected: true, catalogueId: null, genericName: null };
      } else if (m.catalogueId) {
        initialSelections[idx] = {
          rejected: false,
          catalogueId: m.catalogueId,
          genericName: m.matchedGenericName || m.medicineName,
        };
      }
    });
    setSelectedMatches(initialSelections);
    setActionMessage(null);
    setActionError(null);
  }, []);

  const openUploadById = useCallback(
    async (id) => {
      if (!id) return;
      setActionError(null);
      try {
        const [detail, audit] = await Promise.all([
          fetchPrescriptionUpload(id),
          fetchPrescriptionUploadAudit(id).catch(() => []),
        ]);
        hydrateUpload(detail);
        setAuditEntries(audit || []);
      } catch (err) {
        setActionError(err.message || 'Could not open prescription upload.');
      }
    },
    [hydrateUpload]
  );

  const handleUploadComplete = async (created) => {
    hydrateUpload(created);
    await loadHistory(1);
    if (created?.id) {
      fetchPrescriptionUploadAudit(created.id)
        .then((rows) => setAuditEntries(rows || []))
        .catch(() => {});
    }
  };

  const handleSelectCandidate = (medIndex, candidate) => {
    setSelectedMatches((prev) => ({
      ...prev,
      [medIndex]: {
        rejected: false,
        catalogueId: candidate.catalogueId,
        genericName: candidate.genericName,
      },
    }));
    setDraft((prev) => {
      if (!prev) return prev;
      const meds = (prev.medicines || []).map((m, i) =>
        i === medIndex
          ? {
              ...m,
              medicineName: candidate.genericName,
              matchedGenericName: candidate.genericName,
              catalogueId: candidate.catalogueId,
              matchRejected: false,
              editedByPharmacist: true,
            }
          : m
      );
      return { ...prev, medicines: meds };
    });
  };

  const handleRejectMatch = (medIndex) => {
    setSelectedMatches((prev) => ({
      ...prev,
      [medIndex]: { rejected: true, catalogueId: null, genericName: null },
    }));
    setDraft((prev) => {
      if (!prev) return prev;
      const meds = (prev.medicines || []).map((m, i) =>
        i === medIndex
          ? { ...m, catalogueId: null, matchRejected: true, editedByPharmacist: true }
          : m
      );
      return { ...prev, medicines: meds };
    });
  };

  const handleRematch = async () => {
    if (!activeUpload?.id || !draft) return;
    setIsRematching(true);
    setActionError(null);
    try {
      const result = await rematchPrescriptionMedicines(activeUpload.id, {
        medicines: draft.medicines || [],
        extraCatalogue: pharmacyInventory,
      });
      if (result) {
        setActiveUpload((prev) =>
          prev
            ? {
                ...prev,
                medicineMatching: result.medicineMatching,
                confidenceSummary: result.confidenceSummary,
              }
            : prev
        );
        setActionMessage('Catalogue matching updated from your edited prescription fields.');
      }
    } catch (err) {
      setActionError(err.message || 'Could not re-run catalogue matching.');
    } finally {
      setIsRematching(false);
    }
  };

  const submitReviewPayload = async (reviewStatus, extra = {}) => {
    if (!activeUpload?.id || !draft) return;
    setIsSubmitting(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const payload = {
        reviewStatus,
        reviewedText: draft.reviewedText || activeUpload.rawOcrText || 'Pharmacist reviewed',
        correctedFields: {
          patientName: draft.patientName || null,
          prescriptionDate: draft.prescriptionDate || null,
          doctorName: draft.doctorName || null,
          hospitalClinic: draft.hospitalClinic || null,
          diagnosis: draft.diagnosis || null,
          medicines: draft.medicines || [],
        },
        ...extra,
      };
      await submitPrescriptionUploadReview(activeUpload.id, payload);
      await openUploadById(activeUpload.id);
      await loadHistory(pagination.page);
      setActionMessage(
        reviewStatus === 'accepted'
          ? 'Prescription verified by pharmacist. You may now open the verified draft in the Dispensing tab.'
          : reviewStatus === 'rejected'
          ? 'Prescription rejected and logged in the compliance audit trail.'
          : 'Pharmacist corrections saved. Prescription remains in review.'
      );
    } catch (err) {
      setActionError(err.message || 'Failed to record pharmacist review.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendToDispensing = () => {
    if (!activeUpload || !draft) return;
    if (activeUpload.workflowState !== 'pharmacist_verified' && activeUpload.review?.status !== 'accepted') {
      return;
    }
    if (typeof onHandoffVerifiedPrescription === 'function') {
      onHandoffVerifiedPrescription({
        sourceUploadId: activeUpload.id,
        patientName: draft.patientName || '',
        doctorName: draft.doctorName || '',
        hospitalClinic: draft.hospitalClinic || '',
        diagnosis: draft.diagnosis || '',
        prescriptionDate: draft.prescriptionDate || '',
        medicines: draft.medicines || [],
      });
    }
  };

  const ocrConfPct =
    activeUpload?.confidenceSummary?.ocrConfidence?.percentage ??
    (typeof activeUpload?.ocrConfidence === 'number'
      ? Math.round(activeUpload.ocrConfidence)
      : null);
  const matchConfPct =
    activeUpload?.confidenceSummary?.matchingConfidence?.percentage ?? null;

  const isLocked =
    activeUpload?.workflowState === 'pharmacist_verified' ||
    activeUpload?.workflowState === 'rejected' ||
    activeUpload?.review?.status === 'accepted' ||
    activeUpload?.review?.status === 'rejected';

  return (
    <div className="space-y-5">
      {/* Clinical Safety Banner */}
      <div className="rounded-xl border border-[#2A7D75]/30 bg-[#2A7D75]/5 dark:bg-[#2A7D75]/15 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-[#0B192C] dark:text-slate-100">
          <strong className="text-[#1F625B] dark:text-teal-300">Clinical Decision Support Notice:</strong>{' '}
          Prescription OCR and Medicine Catalogue Matching assist pharmacist intake only. Machine-extracted values never authorize dispensing and must be explicitly verified against the original prescription.
        </div>
        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          No external third-party AI transmission
        </span>
      </div>

      {/* Upload + Pipeline Status */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-5">
          <PrescriptionUploadPanel
            onUploadComplete={handleUploadComplete}
            onSelectExistingUpload={openUploadById}
          />
        </div>
        <div className="xl:col-span-7 space-y-3">
          <OCRProcessingStatus upload={activeUpload} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <ConfidenceIndicator
              label="OCR Recognition Quality"
              percentage={ocrConfPct}
              type="ocr"
              showBar
              subtitle={
                activeUpload?.ocrEngine
                  ? `Engine: ${activeUpload.ocrEngine}`
                  : 'Upload or select a prescription'
              }
            />
            <ConfidenceIndicator
              label="Medicine Catalogue Match"
              percentage={matchConfPct}
              type="match"
              showBar
              subtitle={
                activeUpload?.medicineMatching
                  ? `${activeUpload.medicineMatching.exactMatchCount} exact · ${activeUpload.medicineMatching.reviewRequiredCount} review · ${activeUpload.medicineMatching.unmatchedCount} unmatched`
                  : 'Multi-attribute name + strength + form scoring'
              }
            />
          </div>
        </div>
      </div>

      {/* Main Side-by-Side Clinical Review Workbench */}
      {activeUpload && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left sticky column: Original Document Inspector */}
          <div className="xl:col-span-5 xl:sticky xl:top-6 space-y-4">
            <PrescriptionImageViewer upload={activeUpload} />
            <PharmacistVerificationPanel
              upload={activeUpload}
              draft={draft}
              confidenceSummary={activeUpload.confidenceSummary}
              medicineMatching={activeUpload.medicineMatching}
              onSaveCorrections={({ note }) => submitReviewPayload('corrected', { note })}
              onVerifyPrescription={({ confirmedUncertainFields, note }) =>
                submitReviewPayload('accepted', { confirmedUncertainFields, note })
              }
              onRejectPrescription={({ rejectionReason }) =>
                submitReviewPayload('rejected', { rejectionReason })
              }
              onSendToDispensing={handleSendToDispensing}
              isSubmitting={isSubmitting}
              actionMessage={actionMessage}
              actionError={actionError}
            />
          </div>

          {/* Right column: Extracted Details, Medicine Matching, and Review Editor */}
          <div className="xl:col-span-7 space-y-5">
            <ExtractedPrescriptionDetails
              upload={activeUpload}
              extraction={activeUpload.extraction}
              confidenceSummary={activeUpload.confidenceSummary}
            />
            <MedicineMatchResults
              medicineMatching={activeUpload.medicineMatching}
              selectedMatches={selectedMatches}
              onSelectCandidate={isLocked ? undefined : handleSelectCandidate}
              onRejectMatch={isLocked ? undefined : handleRejectMatch}
            />
            <PrescriptionReviewEditor
              draft={draft}
              onChangeDraft={setDraft}
              onRematch={handleRematch}
              isRematching={isRematching}
              disabled={isLocked}
            />
          </div>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          {loadError}
        </div>
      )}

      {/* History & Audit Log */}
      <PrescriptionProcessingHistory
        uploads={uploads}
        pagination={pagination}
        selectedUploadId={activeUpload?.id || null}
        statusFilter={statusFilter}
        searchQuery={searchQuery}
        isLoading={isLoadingList}
        auditEntries={auditEntries}
        onSelectUpload={openUploadById}
        onFilterStatus={(val) => setStatusFilter(val)}
        onSearchChange={(val) => setSearchQuery(val)}
        onPageChange={(p) => loadHistory(p)}
        onRefresh={() => loadHistory(pagination.page)}
      />
    </div>
  );
}
