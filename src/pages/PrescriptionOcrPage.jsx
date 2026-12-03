// FILE PATH: src/pages/PrescriptionOcrPage.jsx
//
// PaddleOCR prescription document intake + machine-extracted text review.
//
// IMPORTANT SAFETY RULES ENFORCED HERE:
//  - Every result is labelled as machine-extracted / AI-extracted data.
//  - Mandatory warning is always visible: AI-extracted prescription
//    information must be reviewed and verified by a qualified healthcare
//    professional before clinical use.
//  - This page NEVER creates or modifies prescriptions, patients or any
//    clinical record — OCR output is stored as an isolated upload document
//    with its own audit trail.
//  - The original document is fetched through an access-gated API route
//    (never a public static /uploads URL).

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  ClipboardList,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  RefreshCw,
  ScanLine,
  Shield,
  Stethoscope,
  Trash2,
  Upload,
} from "lucide-react";

import { PageHeader, Button, EmptyState } from "../components/ui";
import {
  OCR_UPLOAD_SOURCES,
  OCR_MAX_FILE_SIZE_MB,
  validateUploadFile,
  deriveUploadSource,
  uploadPrescriptionOcr,
  fetchPrescriptionUploads,
  fetchPrescriptionUpload,
  fetchPrescriptionUploadAudit,
  deletePrescriptionUpload,
  submitPrescriptionUploadReview,
  prescriptionDocumentUrl,
} from "../api/prescriptionUploads";
import {
  buildPrescriptionUploadsCsv,
  buildPrescriptionUploadsJsonBackup,
  buildBackupFilename,
  downloadBackupFile,
} from "../utils/recordExport";

const MANDATORY_WARNING =
  "AI-extracted prescription information must be reviewed and verified by a qualified healthcare professional before clinical use.";

const STATUS_STYLES = {
  uploaded: "bg-slate-100 text-slate-700 border-slate-200",
  preprocessing: "bg-amber-50 text-amber-700 border-amber-200",
  ocr_running: "bg-blue-50 text-blue-700 border-blue-200",
  ocr_complete: "bg-emerald-50 text-emerald-700 border-emerald-200",
  ocr_failed: "bg-red-50 text-red-700 border-red-200",
};

const STATUS_LABELS = {
  uploaded: "Uploaded",
  preprocessing: "Preprocessing",
  ocr_running: "OCR running",
  ocr_complete: "OCR complete",
  ocr_failed: "OCR failed",
};

const CONFIDENCE_STYLES = {
  high: "bg-emerald-50 text-emerald-700 border-emerald-200",
  medium: "bg-amber-50 text-amber-700 border-amber-200",
  low: "bg-red-50 text-red-700 border-red-200",
  missing: "bg-slate-100 text-slate-500 border-slate-200",
};

const CONFIDENCE_LABELS = {
  high: "High confidence",
  medium: "Medium — verify",
  low: "Low — needs review",
  missing: "Not stated",
};

const REVIEW_STATUS_LABELS = {
  pending_review: "Pending clinician review",
  in_review: "In review",
  corrected: "Corrected (pending acceptance)",
  accepted: "Verified & accepted",
};

// apiClient throws { message, status, data } (see src/api/client.js).
function apiErrorMessage(err, fallback) {
  return err?.data?.error?.message || err?.message || fallback;
}

function StatusBadge({ status }) {
  const cls = STATUS_STYLES[status] || "bg-slate-100 text-slate-700 border-slate-200";
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-xs font-medium ${cls}`}>
      {STATUS_LABELS[status] || status}
    </span>
  );
}

function ConfidenceBadge({ level, score = null }) {
  const cls = CONFIDENCE_STYLES[level] || CONFIDENCE_STYLES.low;
  const label = CONFIDENCE_LABELS[level] || level;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium ${cls}`}>
      {label}
      {typeof score === "number" ? ` (${Math.round(score * 100)}%)` : ""}
    </span>
  );
}

function buildInitialDraft(detail) {
  const ext = detail?.extraction;
  const existingCorrections = detail?.review?.correctedFields;
  return {
    reviewedText: detail?.review?.reviewedText || detail?.rawOcrText || "",
    patientName: existingCorrections?.patientName ?? ext?.patientIdentification?.name?.value ?? "",
    doctorName: existingCorrections?.doctorName ?? ext?.doctorIdentification?.name?.value ?? "",
    diagnosis: existingCorrections?.diagnosis ?? ext?.diagnosis?.value ?? "",
    prescriptionDate: existingCorrections?.prescriptionDate ?? ext?.prescriptionDate?.value ?? "",
    medicines: (existingCorrections?.medicines || ext?.medicines || []).map((m) => ({
      medicineName: m.medicineName || "",
      strength: m.strength || "",
      dosage: m.dosage || "",
      frequency: m.frequency || "",
      duration: m.duration || "",
      route: m.route || "",
      quantity: m.quantity || "",
    })),
    note: detail?.review?.note || "",
    confirmedUncertainFields: Boolean(detail?.review?.confirmedUncertainFields),
  };
}

export default function PrescriptionOcrPage({ addToast }) {
  const navigate = useNavigate();
  const [file, setFile] = useState(null);
  const [uploadSource, setUploadSource] = useState("image");
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState("");
  const [uploads, setUploads] = useState([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [auditEntries, setAuditEntries] = useState([]);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);
  const [reviewDraft, setReviewDraft] = useState(null);
  const [isEditingReview, setIsEditingReview] = useState(false);
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const fileInputRef = useRef(null);

  const loadList = useCallback(async (targetPage = page, signal = undefined) => {
    setIsLoadingList(true);
    try {
      const res = await fetchPrescriptionUploads(
        { page: targetPage, limit: 10 },
        signal ? { signal } : {}
      );
      if (signal?.aborted) return;
      setUploads(res.data || []);
      setTotal(res.pagination?.total || 0);
      setTotalPages(res.pagination?.totalPages || 1);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      addToast?.("Could not load uploads", apiErrorMessage(err, "Request failed."), "error");
    } finally {
      if (!signal?.aborted) setIsLoadingList(false);
    }
  }, [page, addToast]);

  useEffect(() => {
    const controller = new AbortController();
    loadList(1, controller.signal);
    return () => controller.abort();
  }, []);

  async function loadDetailAndAudit(id, preloadedDetail = null) {
    setIsLoadingAudit(true);
    setReviewError("");
    setAuditEntries([]);

    if (preloadedDetail) {
      setSelectedDetail(preloadedDetail);
      setReviewDraft(buildInitialDraft(preloadedDetail));
    } else {
      setIsLoadingDetail(true);
    }

    try {
      const [detail, audit] = await Promise.all([
        preloadedDetail ? Promise.resolve(preloadedDetail) : fetchPrescriptionUpload(id),
        fetchPrescriptionUploadAudit(id).catch(() => []),
      ]);
      setSelectedDetail(detail);
      setReviewDraft(buildInitialDraft(detail));
      setAuditEntries(audit);
    } catch {
      if (!preloadedDetail) {
        setSelectedDetail(null);
        setReviewDraft(null);
      }
      setAuditEntries([]);
    } finally {
      setIsLoadingDetail(false);
      setIsLoadingAudit(false);
    }
  }

  function selectFile(nextFile) {
    setLocalError("");
    if (!nextFile) return;

    const source = deriveUploadSource(nextFile);
    const check = validateUploadFile(nextFile, { uploadSource: source });
    if (!check.ok) {
      setFile(null);
      setLocalError(check.error);
      return;
    }
    setFile(nextFile);
    setUploadSource(source);
  }

  function handleDrop(e) {
    e.preventDefault();
    setIsDragging(false);
    selectFile(e.dataTransfer.files?.[0]);
  }

  function handleChange(e) {
    selectFile(e.target.files?.[0]);
    e.target.value = "";
  }

  async function handleUpload() {
    const check = validateUploadFile(file, { uploadSource });
    if (!check.ok) {
      setLocalError(check.error);
      return;
    }

    setIsUploading(true);
    setLocalError("");
    try {
      const result = await uploadPrescriptionOcr(file, { uploadSource });
      setFile(null);
      addToast?.(
        "Document processed",
        result.status === "ocr_complete"
          ? "Machine-extracted text and structured fields are ready for review."
          : result.status === "ocr_failed"
            ? `OCR failed: ${result.errorMessage || "unknown error"}`
            : "Upload recorded.",
        result.status === "ocr_failed" ? "error" : "success"
      );
      setPage(1);
      await loadList(1);
      setSelectedId(result.id);
      setIsEditingReview(false);
      await loadDetailAndAudit(result.id, result);
    } catch (err) {
      const apiMessage = apiErrorMessage(err, "Upload failed.");
      setLocalError(apiMessage);
      addToast?.("Upload failed", apiMessage, "error");
    } finally {
      setIsUploading(false);
    }
  }

  function handleSelect(id) {
    setSelectedId(id);
    setIsEditingReview(false);
    loadDetailAndAudit(id);
  }

  async function handleStartReview() {
    if (!selected) return;
    setReviewError("");
    try {
      await submitPrescriptionUploadReview(selected.id, { action: "start" });
      await loadDetailAndAudit(selected.id);
      setIsEditingReview(true);
    } catch (err) {
      setIsEditingReview(false);
      setReviewError(apiErrorMessage(err, "Could not start review."));
    }
  }

  function handleOpenInClinicalAi() {
    if (!selected) return;
    const medNames = (extraction?.medicines || [])
      .map((m) => [m.medicineName, m.strength].filter(Boolean).join(" ").trim())
      .filter(Boolean);
    const diagnosis = review?.correctedFields?.diagnosis || extraction?.diagnosis?.value || "";
    navigate("/clinical-assistant", {
      state: {
        source: "prescription-ocr",
        prefillMedicines: medNames,
        prefillDiagnosis: diagnosis,
        prefillQuery:
          medNames.length > 0
            ? "Check these extracted medicines for drug-drug interactions, duplicates, and key clinician verification points."
            : "",
      },
    });
  }

  function updateMedicineDraft(index, field, value) {
    setReviewDraft((prev) => {
      if (!prev) return prev;
      const nextMeds = prev.medicines.map((m, idx) =>
        idx === index ? { ...m, [field]: value } : m
      );
      return { ...prev, medicines: nextMeds };
    });
  }

  async function handleSubmitReview(targetStatus = "accepted") {
    if (!selected || !reviewDraft) return;
    setReviewError("");

    const hasUncertain = Boolean(selected?.extraction?.hasUncertainFields);
    if (targetStatus === "accepted" && hasUncertain && !reviewDraft.confirmedUncertainFields) {
      setReviewError(
        "Please explicitly confirm that you have verified all uncertain/low-confidence fields against the original document before accepting."
      );
      return;
    }

    setIsSubmittingReview(true);
    try {
      await submitPrescriptionUploadReview(selected.id, {
        action: "submit",
        reviewStatus: targetStatus,
        reviewedText: reviewDraft.reviewedText || selected.rawOcrText || "",
        correctedFields: {
          patientName: reviewDraft.patientName || null,
          doctorName: reviewDraft.doctorName || null,
          diagnosis: reviewDraft.diagnosis || null,
          prescriptionDate: reviewDraft.prescriptionDate || null,
          medicines: reviewDraft.medicines,
        },
        confirmedUncertainFields: reviewDraft.confirmedUncertainFields,
        note: reviewDraft.note || undefined,
      });

      addToast?.(
        targetStatus === "accepted" ? "Review verified" : "Corrections saved",
        "Human review and field corrections have been recorded in the audit trail.",
        "success"
      );
      setIsEditingReview(false);
      await loadDetailAndAudit(selected.id);
    } catch (err) {
      const msg = apiErrorMessage(err, "Could not save human review.");
      setReviewError(msg);
      addToast?.("Review failed", msg, "error");
    } finally {
      setIsSubmittingReview(false);
    }
  }

  async function handleDelete(id) {
    try {
      await deletePrescriptionUpload(id);
      addToast?.("Upload deleted", "The record was soft-deleted (files retained).", "success");
      if (selectedId === id) {
        setSelectedId(null);
        setSelectedDetail(null);
        setReviewDraft(null);
        setAuditEntries([]);
      }
      await loadList(page);
    } catch (err) {
      const apiMessage = apiErrorMessage(err, "Delete failed.");
      addToast?.("Delete failed", apiMessage, "error");
    }
  }

  function handleExportCsv() {
    if (!uploads.length) return;
    const csv = buildPrescriptionUploadsCsv(uploads);
    downloadBackupFile(csv, buildBackupFilename("medicare-prescription-ocr-backup", "csv"), "csv");
    addToast?.("Backup exported", `Exported ${uploads.length} OCR record(s) as CSV.`, "success");
  }

  function handleExportJson() {
    if (!uploads.length) return;
    const json = buildPrescriptionUploadsJsonBackup(uploads, { page, count: uploads.length });
    downloadBackupFile(json, buildBackupFilename("medicare-prescription-ocr-backup", "json"), "json");
    addToast?.("Backup exported", `Exported ${uploads.length} OCR record(s) as JSON.`, "success");
  }

  const listFallback = uploads.find((u) => u.id === selectedId) || null;
  const selected =
    selectedDetail && selectedDetail.id === selectedId ? selectedDetail : listFallback;
  const extraction = selected?.extraction || null;
  const medicineSafety = selected?.medicineSafety || null;
  const review = selected?.review || null;
  const isPdf = selected?.mimeType === "application/pdf";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Prescription OCR"
        subtitle="Upload prescription documents for machine text extraction, structured parsing, and clinician verification"
        icon={<ScanLine size={22} />}
      />

      {/* Mandatory safety warning — always visible */}
      <div className="flex items-start gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800">
        <AlertTriangle size={20} className="shrink-0 mt-0.5" />
        <div className="text-sm">
          <p className="font-semibold mb-1">{MANDATORY_WARNING}</p>
          <p>
            Extracted values below are <strong>machine-extracted (AI OCR) output</strong> and may
            contain errors. Confidence scores reflect extraction quality only, never clinical
            correctness. No clinical record is created from an upload.
          </p>
        </div>
      </div>

      {/* Upload panel */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-soft p-6">
        <h2 className="text-lg font-semibold text-slate-900 mb-1 flex items-center gap-2">
          <Upload size={18} /> Upload document
        </h2>
        <p className="text-sm text-slate-500 mb-4">
          JPG, PNG, WEBP or PDF (embedded-text and scanned multi-page PDFs) — up to{" "}
          {OCR_MAX_FILE_SIZE_MB} MB. Documents are stored privately and never exposed via a public
          URL.
        </p>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`relative border-2 border-dashed rounded-2xl p-8 text-center transition-colors ${
            isDragging
              ? "border-indigo-500 bg-indigo-50"
              : localError
                ? "border-red-300 bg-red-50"
                : "border-slate-300 bg-slate-50"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={handleChange}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            aria-label="Select prescription document"
          />
          <FileText size={32} className="mx-auto text-slate-400 mb-3" />
          {file ? (
            <p className="text-sm text-slate-700">
              <span className="font-semibold">{file.name}</span> ({(file.size / 1024).toFixed(0)} KB)
              — source: <span className="font-medium">{uploadSource}</span>
            </p>
          ) : (
            <p className="text-sm text-slate-500">
              Drag & drop a prescription document here, or{" "}
              <span className="text-indigo-600 font-medium">browse files</span>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 mt-4">
          <label className="text-sm text-slate-600">Upload source</label>
          <select
            value={uploadSource}
            onChange={(e) => setUploadSource(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
            disabled={file?.type === "application/pdf"}
          >
            {OCR_UPLOAD_SOURCES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <div className="flex-1" />

          <Button onClick={handleUpload} disabled={!file || isUploading} loading={isUploading}>
            {isUploading ? "Processing…" : "Upload & Extract Text"}
          </Button>
        </div>

        {localError && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {localError}
          </p>
        )}
      </div>

      {/* History + detail */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 shadow-soft p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              <ClipboardList size={18} /> Upload history
            </h2>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleExportCsv}
                disabled={uploads.length === 0}
                aria-label="Export OCR uploads as CSV"
              >
                <Download size={14} className="mr-1" /> CSV
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleExportJson}
                disabled={uploads.length === 0}
                aria-label="Export OCR uploads as JSON"
              >
                <Download size={14} className="mr-1" /> JSON
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => loadList(page)}
                disabled={isLoadingList}
                aria-label="Refresh upload history"
              >
                <RefreshCw size={14} />
              </Button>
            </div>
          </div>

          {isLoadingList ? (
            <p className="text-sm text-slate-500 py-6 text-center">Loading…</p>
          ) : uploads.length === 0 ? (
            <EmptyState
              title="No uploads yet"
              description="Uploaded prescription documents will appear here."
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {uploads.map((u) => (
                <li
                  key={u.id}
                  className={`py-3 flex items-start gap-3 cursor-pointer hover:bg-slate-50 rounded-lg px-2 -mx-2 ${
                    u.id === selectedId ? "bg-indigo-50" : ""
                  }`}
                  onClick={() => handleSelect(u.id)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-800 truncate">
                      {u.originalFilename}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {u.uploadSource} · {new Date(u.createdAt).toLocaleString()} ·{" "}
                      {(u.fileSizeBytes / 1024).toFixed(0)} KB
                    </p>
                  </div>
                  <StatusBadge status={u.status} />
                </li>
              ))}
            </ul>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-4 text-sm">
              <button
                className="text-indigo-600 disabled:text-slate-300"
                disabled={page <= 1}
                onClick={() => {
                  const next = page - 1;
                  setPage(next);
                  loadList(next);
                }}
              >
                ← Previous
              </button>
              <span className="text-slate-500">
                Page {page} of {totalPages} ({total} total)
              </span>
              <button
                className="text-indigo-600 disabled:text-slate-300"
                disabled={page >= totalPages}
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  loadList(next);
                }}
              >
                Next →
              </button>
            </div>
          )}
        </div>

        <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 shadow-soft p-5">
          {!selected ? (
            <EmptyState
              title="Select an upload"
              description="Choose an entry to inspect the original document, machine-extracted fields, confidence indicators, and human review workflow."
            />
          ) : (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-slate-900 truncate">
                    {selected.originalFilename}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selected.mimeType} · SHA-256{" "}
                    <span className="font-mono">
                      {(selected.checksumSha256 || "").slice(0, 16)}…
                    </span>
                    {selected.ocrEngine ? ` · engine: ${selected.ocrEngine}` : ""}
                  </p>
                </div>
                <StatusBadge status={selected.status} />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <p className="text-xs text-slate-500">OCR Confidence</p>
                  <p className="font-semibold text-slate-800">
                    {selected.ocrConfidence !== null ? `${selected.ocrConfidence}%` : "—"}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <p className="text-xs text-slate-500">Extraction Tier</p>
                  <div className="mt-1">
                    {extraction?.overallConfidence ? (
                      <ConfidenceBadge
                        level={extraction.overallConfidence.level}
                        score={extraction.overallConfidence.score}
                      />
                    ) : (
                      <span className="font-semibold text-slate-800">—</span>
                    )}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <p className="text-xs text-slate-500">Review Status</p>
                  <p className="font-semibold text-slate-800 text-xs mt-1">
                    {REVIEW_STATUS_LABELS[review?.status || "pending_review"]}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <p className="text-xs text-slate-500">Duration</p>
                  <p className="font-semibold text-slate-800">
                    {selected.ocrDurationMs !== null ? `${selected.ocrDurationMs} ms` : "—"}
                  </p>
                </div>
              </div>

              {selected.status === "ocr_failed" && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                  OCR failed: {selected.errorMessage || "unknown error"}
                </div>
              )}

              {/* Original Document Preview (via access-gated API route) */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-slate-700">
                    Original document preview
                  </h3>
                  <a
                    href={prescriptionDocumentUrl(selected.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
                  >
                    Open full document <ExternalLink size={12} />
                  </a>
                </div>
                {isPdf ? (
                  <iframe
                    title={`Original PDF: ${selected.originalFilename}`}
                    src={prescriptionDocumentUrl(selected.id)}
                    className="w-full h-56 rounded-lg border border-slate-200 bg-white"
                  />
                ) : (
                  <div className="flex justify-center bg-white rounded-lg border border-slate-200 p-2 max-h-60 overflow-auto">
                    <img
                      src={prescriptionDocumentUrl(selected.id)}
                      alt={`Original prescription ${selected.originalFilename}`}
                      className="max-h-56 object-contain"
                    />
                  </div>
                )}
              </div>

              {/* Structured Clinical Extraction (Machine-Extracted) */}
              {isLoadingDetail ? (
                <p className="text-sm text-slate-500">Loading structured extraction…</p>
              ) : extraction ? (
                <div className="space-y-4 rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                        <Shield size={15} className="text-indigo-600" />
                        Structured Clinical Extraction{" "}
                        <span className="font-normal text-slate-400">(machine-extracted)</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Confidence reflects OCR extraction quality only, not clinical correctness.
                      </p>
                    </div>
                    <ConfidenceBadge
                      level={extraction.overallConfidence?.level || "low"}
                      score={extraction.overallConfidence?.score ?? null}
                    />
                  </div>

                  {extraction.overallConfidence?.reasons?.length > 0 && (
                    <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 space-y-1">
                      {extraction.overallConfidence.reasons.map((reason, idx) => (
                        <li key={idx}>• {reason}</li>
                      ))}
                    </ul>
                  )}

                  {/* Document-level extracted metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {[
                      {
                        label: "Patient",
                        field: extraction.patientIdentification?.name,
                        corrected: review?.correctedFields?.patientName,
                      },
                      {
                        label: "Doctor",
                        field: extraction.doctorIdentification?.name,
                        corrected: review?.correctedFields?.doctorName,
                      },
                      {
                        label: "Diagnosis",
                        field: extraction.diagnosis,
                        corrected: review?.correctedFields?.diagnosis,
                      },
                      {
                        label: "Prescription Date",
                        field: extraction.prescriptionDate,
                        corrected: review?.correctedFields?.prescriptionDate,
                      },
                    ].map(({ label, field, corrected }) => (
                      <div
                        key={label}
                        className="p-2.5 rounded-lg bg-slate-50 border border-slate-200"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-semibold text-slate-600">{label}</span>
                          <ConfidenceBadge level={field?.confidenceLevel || "missing"} />
                        </div>
                        <p className="text-slate-800">
                          <span className="text-slate-400">Machine:</span>{" "}
                          {field?.value || <em className="text-slate-400">unknown / not stated</em>}
                        </p>
                        {corrected && corrected !== field?.value && (
                          <p className="text-emerald-700 font-medium mt-0.5">
                            Reviewer corrected: {corrected}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Extracted Medicines */}
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      Extracted Medicines ({extraction.medicines?.length || 0})
                    </h4>
                    {!extraction.medicines || extraction.medicines.length === 0 ? (
                      <p className="text-xs text-slate-500 italic">
                        No medicines could be reliably extracted from the OCR text.
                      </p>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-2.5">Medicine</th>
                              <th className="py-2 px-2.5">Strength</th>
                              <th className="py-2 px-2.5">Dosage</th>
                              <th className="py-2 px-2.5">Frequency</th>
                              <th className="py-2 px-2.5">Duration</th>
                              <th className="py-2 px-2.5">Route / Qty</th>
                              <th className="py-2 px-2.5">Confidence</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {extraction.medicines.map((med, idx) => (
                              <tr key={idx} className={med.needsHumanReview ? "bg-amber-50/40" : ""}>
                                <td className="py-2 px-2.5 font-medium text-slate-800">
                                  {med.medicineName}
                                  {med.matchType !== "exact" && (
                                    <span className="block text-[11px] text-amber-700">
                                      Match: {med.matchType} (verify spelling)
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-2.5">{med.strength || "—"}</td>
                                <td className="py-2 px-2.5">{med.dosage || "—"}</td>
                                <td className="py-2 px-2.5">{med.frequency || "—"}</td>
                                <td className="py-2 px-2.5">{med.duration || "—"}</td>
                                <td className="py-2 px-2.5">
                                  {[med.route, med.quantity].filter(Boolean).join(" · ") || "—"}
                                </td>
                                <td className="py-2 px-2.5">
                                  <ConfidenceBadge
                                    level={med.confidenceLevel}
                                    score={med.confidence}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}

              {/* Deterministic Medicine Intelligence (Advisory Only) */}
              {medicineSafety && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                        <Stethoscope size={15} className="text-indigo-600" />
                        Medicine Intelligence & Drug Safety{" "}
                        <span className="font-normal text-slate-400">(advisory check)</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Cross-checked against deterministic pharmacology rules. Requires pharmacist
                        or physician review.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2.5 py-0.5 rounded-md border text-xs font-semibold uppercase ${
                          medicineSafety.riskLevel === "critical" || medicineSafety.riskLevel === "high"
                            ? "bg-rose-50 text-rose-700 border-rose-200"
                            : medicineSafety.riskLevel === "medium"
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                        }`}
                      >
                        Risk: {medicineSafety.riskLevel || "low"}
                      </span>
                      <Button variant="secondary" size="sm" onClick={handleOpenInClinicalAi}>
                        Open in Clinical AI
                      </Button>
                    </div>
                  </div>

                  {medicineSafety.interactions?.length > 0 && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
                      <p className="font-semibold">
                        Potential Drug Interactions ({medicineSafety.interactions.length})
                      </p>
                      {medicineSafety.interactions.map((item, idx) => (
                        <p key={idx}>
                          • <strong>{item.drugs?.join(" + ") || item.pair || "Interaction"}</strong>{" "}
                          ({item.severity || "check"}): {item.description || item.mechanism || item.recommendation}
                        </p>
                      ))}
                    </div>
                  )}

                  {medicineSafety.duplicates?.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                      <p className="font-semibold">
                        Duplicate Therapy Warnings ({medicineSafety.duplicates.length})
                      </p>
                      {medicineSafety.duplicates.map((dup, idx) => (
                        <p key={idx}>
                          • {dup.genericName || dup.category}: {dup.reason || dup.message}
                        </p>
                      ))}
                    </div>
                  )}

                  {medicineSafety.contraindications?.length > 0 && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
                      <p className="font-semibold">
                        Condition Contraindications ({medicineSafety.contraindications.length})
                      </p>
                      {medicineSafety.contraindications.map((ci, idx) => (
                        <p key={idx}>
                          • <strong>{ci.medicineName}</strong>: {ci.reason}
                        </p>
                      ))}
                    </div>
                  )}

                  {medicineSafety.highRiskMedicines?.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                      <p className="font-semibold">
                        High-Risk Medicines Flagged ({medicineSafety.highRiskMedicines.length})
                      </p>
                      {medicineSafety.highRiskMedicines.map((hr, idx) => (
                        <p key={idx}>
                          • <strong>{hr.medicineName}</strong>: {hr.reason}
                        </p>
                      ))}
                    </div>
                  )}

                  {!medicineSafety.interactions?.length &&
                    !medicineSafety.duplicates?.length &&
                    !medicineSafety.contraindications?.length &&
                    !medicineSafety.highRiskMedicines?.length && (
                      <p className="text-xs text-slate-600">
                        No high-severity interactions or duplicate therapies flagged among{" "}
                        {medicineSafety.recognizedMedicines?.length || 0} recognized formulary
                        medicine(s). Always confirm manually against the original prescription.
                      </p>
                    )}
                </div>
              )}

              {!medicineSafety && selected.status === "ocr_complete" && (
                <div className="flex justify-end">
                  <Button variant="secondary" size="sm" onClick={handleOpenInClinicalAi}>
                    <Stethoscope size={13} /> Open in Clinical AI
                  </Button>
                </div>
              )}

              {/* Human Review & Correction Workflow */}
              {selected.status === "ocr_complete" && reviewDraft && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Clinician Review & Verification
                      </h3>
                      <p className="text-xs text-slate-600">
                        Status:{" "}
                        <span className="font-semibold">
                          {REVIEW_STATUS_LABELS[review?.status || "pending_review"]}
                        </span>
                        {review?.reviewer ? ` · Reviewer: ${review.reviewer}` : ""}
                        {review?.reviewedAt
                          ? ` · ${new Date(review.reviewedAt).toLocaleString()}`
                          : ""}
                      </p>
                    </div>
                    {!isEditingReview && (
                      <Button size="sm" onClick={handleStartReview}>
                        <Pencil size={13} />{" "}
                        {review?.reviewed ? "Update review" : "Review & Verify"}
                      </Button>
                    )}
                  </div>

                  {isEditingReview && (
                    <div className="space-y-3 pt-2 border-t border-indigo-100">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <label className="block">
                          <span className="font-medium text-slate-700">
                            Patient Name (reviewer-corrected)
                          </span>
                          <input
                            type="text"
                            value={reviewDraft.patientName}
                            onChange={(e) =>
                              setReviewDraft((d) => ({ ...d, patientName: e.target.value }))
                            }
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
                          />
                        </label>
                        <label className="block">
                          <span className="font-medium text-slate-700">
                            Doctor Name (reviewer-corrected)
                          </span>
                          <input
                            type="text"
                            value={reviewDraft.doctorName}
                            onChange={(e) =>
                              setReviewDraft((d) => ({ ...d, doctorName: e.target.value }))
                            }
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
                          />
                        </label>
                        <label className="block">
                          <span className="font-medium text-slate-700">
                            Diagnosis (reviewer-corrected)
                          </span>
                          <input
                            type="text"
                            value={reviewDraft.diagnosis}
                            onChange={(e) =>
                              setReviewDraft((d) => ({ ...d, diagnosis: e.target.value }))
                            }
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
                          />
                        </label>
                        <label className="block">
                          <span className="font-medium text-slate-700">
                            Prescription Date (reviewer-corrected)
                          </span>
                          <input
                            type="text"
                            value={reviewDraft.prescriptionDate}
                            onChange={(e) =>
                              setReviewDraft((d) => ({ ...d, prescriptionDate: e.target.value }))
                            }
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
                          />
                        </label>
                      </div>

                      {reviewDraft.medicines.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-slate-700">
                            Medicines (edit any misread fields)
                          </p>
                          {reviewDraft.medicines.map((med, idx) => (
                            <div
                              key={idx}
                              className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg bg-white border border-slate-200 text-xs"
                            >
                              <input
                                type="text"
                                placeholder="Medicine name"
                                value={med.medicineName}
                                onChange={(e) =>
                                  updateMedicineDraft(idx, "medicineName", e.target.value)
                                }
                                className="px-2 py-1 rounded border border-slate-300"
                              />
                              <input
                                type="text"
                                placeholder="Strength"
                                value={med.strength}
                                onChange={(e) =>
                                  updateMedicineDraft(idx, "strength", e.target.value)
                                }
                                className="px-2 py-1 rounded border border-slate-300"
                              />
                              <input
                                type="text"
                                placeholder="Frequency"
                                value={med.frequency}
                                onChange={(e) =>
                                  updateMedicineDraft(idx, "frequency", e.target.value)
                                }
                                className="px-2 py-1 rounded border border-slate-300"
                              />
                              <input
                                type="text"
                                placeholder="Duration"
                                value={med.duration}
                                onChange={(e) =>
                                  updateMedicineDraft(idx, "duration", e.target.value)
                                }
                                className="px-2 py-1 rounded border border-slate-300"
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      <label className="block text-xs">
                        <span className="font-medium text-slate-700">
                          Reviewed text (machine raw OCR remains preserved immutably)
                        </span>
                        <textarea
                          rows={4}
                          value={reviewDraft.reviewedText}
                          onChange={(e) =>
                            setReviewDraft((d) => ({ ...d, reviewedText: e.target.value }))
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-800"
                        />
                      </label>

                      <label className="block text-xs">
                        <span className="font-medium text-slate-700">Reviewer note (optional)</span>
                        <input
                          type="text"
                          value={reviewDraft.note}
                          onChange={(e) =>
                            setReviewDraft((d) => ({ ...d, note: e.target.value }))
                          }
                          placeholder="e.g., Verified dosage against original scan"
                          className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
                        />
                      </label>

                      {extraction?.hasUncertainFields && (
                        <label className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={reviewDraft.confirmedUncertainFields}
                            onChange={(e) =>
                              setReviewDraft((d) => ({
                                ...d,
                                confirmedUncertainFields: e.target.checked,
                              }))
                            }
                            className="mt-0.5"
                          />
                          <span>
                            I confirm that I have inspected the original prescription document and
                            manually verified all uncertain / low-confidence fields before accepting.
                          </span>
                        </label>
                      )}

                      {reviewError && (
                        <p role="alert" className="text-xs text-red-600 font-medium">
                          {reviewError}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setIsEditingReview(false)}
                          disabled={isSubmittingReview}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleSubmitReview("corrected")}
                          disabled={isSubmittingReview}
                        >
                          Save Corrections
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleSubmitReview("accepted")}
                          loading={isSubmittingReview}
                          disabled={isSubmittingReview}
                        >
                          <Check size={13} /> Accept Verified Review
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Raw Machine-Extracted Text (Immutable) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-slate-700">
                    Machine-extracted text{" "}
                    <span className="font-normal text-slate-400">(AI OCR output)</span>
                  </h3>
                </div>
                <pre className="whitespace-pre-wrap max-h-64 overflow-auto p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-800 font-mono">
                  {selected.rawOcrText ||
                    (selected.status === "ocr_failed"
                      ? "No text extracted — OCR failed."
                      : "No extracted text yet.")}
                </pre>
                <p className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  {MANDATORY_WARNING}
                </p>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Audit history</h3>
                {isLoadingAudit ? (
                  <p className="text-sm text-slate-500">Loading audit trail…</p>
                ) : auditEntries.length === 0 ? (
                  <p className="text-sm text-slate-500">No audit entries.</p>
                ) : (
                  <ul className="space-y-1.5 max-h-48 overflow-auto">
                    {auditEntries.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex items-start gap-2 text-xs text-slate-600"
                      >
                        <span className="font-mono font-semibold text-slate-700 shrink-0">
                          {entry.action}
                        </span>
                        <span className="text-slate-400 shrink-0">
                          {new Date(entry.createdAt).toLocaleString()}
                        </span>
                        <span className="truncate">
                          {entry.actorLabel || "unknown actor"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    navigate("/clinical-ai", {
                      state: { sourceUploadId: selected.id },
                    })
                  }
                >
                  <Stethoscope size={14} /> Analyze in AI Clinical Assistant
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => handleDelete(selected.id)}
                >
                  <Trash2 size={14} /> Soft delete
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
