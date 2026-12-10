// src/components/clinical-ai/DocumentAnalysisPanel.jsx
//
// Integrates with the EXISTING Prescription OCR uploads workflow (/api/prescription-uploads)
// in strict read-only mode (never creates a second OCR engine, never overwrites OCR text,
// never auto-approves extracted medicines), and also allows pasting medical/laboratory
// report text for MedGemma clinical explanation.

import { useEffect, useState } from "react";
import { FileSearch, FileText, RefreshCw, ScanLine, Sparkles } from "lucide-react";
import { fetchPrescriptionUploads } from "../../api/prescriptionUploads";

export default function DocumentAnalysisPanel({
  documentText,
  documentTitle,
  onDocumentTextChange,
  onDocumentTitleChange,
  selectedUploadId,
  onSelectUploadId,
  onAnalyzeSelectedOcr,
  canAnalyzeOcr = true,
  isBusy = false,
}) {
  const [mode, setMode] = useState(selectedUploadId ? "ocr" : "text");
  const [uploads, setUploads] = useState([]);
  const [loadingUploads, setLoadingUploads] = useState(false);
  const [uploadsError, setUploadsError] = useState("");

  const loadUploads = async (signal) => {
    if (!canAnalyzeOcr) return;
    setLoadingUploads(true);
    setUploadsError("");
    try {
      const res = await fetchPrescriptionUploads({ page: 1, limit: 10 }, signal ? { signal } : {});
      if (signal?.aborted) return;
      setUploads(res?.data || []);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      setUploadsError(
        err?.data?.error?.message ||
          "Could not fetch existing Prescription OCR uploads (database or permissions may be unavailable)."
      );
    } finally {
      if (!signal?.aborted) setLoadingUploads(false);
    }
  };

  useEffect(() => {
    if (selectedUploadId) {
      setMode("ocr");
    }
  }, [selectedUploadId]);

  useEffect(() => {
    if (mode !== "ocr" || !canAnalyzeOcr) return;
    const controller = new AbortController();
    loadUploads(controller.signal);
    return () => controller.abort();
  }, [mode, canAnalyzeOcr]);

  return (
    <div className="frost-panel rounded-2xl border border-slate-200/80 dark:border-slate-700/70 p-4 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSearch size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
            Document &amp; OCR Analysis
          </h3>
        </div>

        <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800/80 p-0.5 border border-slate-200/80 dark:border-slate-700/70">
          <button
            type="button"
            onClick={() => setMode("text")}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors inline-flex items-center gap-1 ${
              mode === "text"
                ? "bg-white dark:bg-slate-900 text-[#0B192C] dark:text-white shadow-sm"
                : "text-slate-600 dark:text-slate-300"
            }`}
          >
            <FileText size={12} /> Report / Lab Text
          </button>
          {canAnalyzeOcr && (
            <button
              type="button"
              onClick={() => setMode("ocr")}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors inline-flex items-center gap-1 ${
                mode === "ocr"
                  ? "bg-white dark:bg-slate-900 text-[#0B192C] dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              <ScanLine size={12} /> Existing OCR Upload
            </button>
          )}
        </div>
      </div>

      {mode === "text" ? (
        <div className="space-y-2.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
              Document Label (Optional)
            </label>
            <input
              type="text"
              value={documentTitle}
              disabled={isBusy}
              onChange={(e) => onDocumentTitleChange(e.target.value)}
              maxLength={200}
              placeholder="e.g., Metabolic Panel Lab Report / Discharge Summary"
              className="w-full px-3 py-1.5 rounded-xl text-xs bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
              Medical Report, Lab Results, or Prescription Text
            </label>
            <textarea
              rows={5}
              value={documentText}
              disabled={isBusy}
              onChange={(e) => onDocumentTextChange(e.target.value)}
              maxLength={16000}
              placeholder="Paste de-identified laboratory values, clinical summary, or prescription text here for structured interpretation..."
              className="w-full px-3 py-2 rounded-xl text-xs font-mono bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40 resize-y"
            />
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              <span>De-identified automatically before MedGemma inference</span>
              <span>{documentText.length} / 16,000</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Select a processed Prescription OCR upload. Read-only: preserves original OCR text,
              confidence scores, medicine matching, and pharmacist verification status.
            </p>
            <button
              type="button"
              onClick={() => loadUploads()}
              disabled={loadingUploads}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 shrink-0"
            >
              <RefreshCw size={11} className={loadingUploads ? "animate-spin" : ""} /> Refresh
            </button>
          </div>

          {uploadsError && (
            <p className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl px-3 py-2">
              {uploadsError}
            </p>
          )}

          {loadingUploads ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
              Loading existing Prescription OCR records...
            </p>
          ) : uploads.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-700/60 rounded-xl p-3">
              No Prescription OCR uploads available yet. Upload a prescription in the Prescription
              OCR module or paste text using the Report / Lab Text tab.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-auto pr-1">
              {uploads.map((item) => {
                const active = selectedUploadId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectUploadId(item.id)}
                    className={`w-full text-left px-3 py-2 rounded-xl border text-xs transition-colors ${
                      active
                        ? "border-[#2A7D75] bg-[#2A7D75]/10 text-[#0B192C] dark:text-white"
                        : "border-slate-200/80 dark:border-slate-700/70 bg-white/75 dark:bg-slate-900/50 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-900"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{item.originalFilename}</span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {typeof item.ocrConfidence === "number"
                          ? `${Math.round(item.ocrConfidence)}%`
                          : item.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      Status: {item.status} · Source: {item.uploadSource}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {selectedUploadId && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onAnalyzeSelectedOcr(selectedUploadId)}
              className="w-full py-2 px-3.5 rounded-xl bg-[#2A7D75] hover:bg-[#236B64] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Sparkles size={14} />
              Analyze Selected OCR Prescription (Read-Only)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
