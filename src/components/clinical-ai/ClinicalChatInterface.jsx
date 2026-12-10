// src/components/clinical-ai/ClinicalChatInterface.jsx
//
// Full Phase 3 MedGemma AI Clinical Assistant workspace composing all modular
// clinical-ai components with strict PHI hygiene (zero browser storage),
// AbortController cancellation, honest MODEL NOT CONFIGURED visibility, and
// non-destructive Prescription OCR integration.

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, BrainCircuit, Loader2, Trash2 } from "lucide-react";
import {
  fetchMedGemmaStatus,
  queryMedGemmaClinical,
  analyzeClinicalDocument,
  analyzePrescriptionOcrWithMedGemma,
  classifyMedGemmaError,
} from "../../api/medgemma";
import ModelStatusIndicator from "./ModelStatusIndicator";
import SafetyWarningPanel from "./SafetyWarningPanel";
import ClinicalInputPanel from "./ClinicalInputPanel";
import ClinicalHistoryContext from "./ClinicalHistoryContext";
import DocumentAnalysisPanel from "./DocumentAnalysisPanel";
import AIResponsePanel from "./AIResponsePanel";

const INITIAL_CONTEXT = {
  currentMedicines: [],
  knownAllergies: [],
  diagnosisText: "",
  patientHistorySummary: "",
};

export default function ClinicalChatInterface({
  userRole = "Admin",
  initialUploadId = null,
  addToast,
}) {
  const [statusData, setStatusData] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState("");

  const [taskType, setTaskType] = useState(initialUploadId ? "ocr_analysis" : "clinical_qa");
  const [question, setQuestion] = useState("");
  const [documentTitle, setDocumentTitle] = useState("");
  const [documentText, setDocumentText] = useState("");
  const [selectedUploadId, setSelectedUploadId] = useState(initialUploadId || "");
  const [context, setContext] = useState(INITIAL_CONTEXT);

  const [isBusy, setIsBusy] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [history, setHistory] = useState([]);
  const [verifications, setVerifications] = useState({});

  const activeAbortRef = useRef(null);

  const loadStatus = useCallback(async (signal) => {
    setLoadingStatus(true);
    setStatusError("");
    try {
      const data = await fetchMedGemmaStatus(signal ? { signal } : {});
      if (signal?.aborted) return;
      setStatusData(data);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      const classified = classifyMedGemmaError(err);
      setStatusError(classified.message);
    } finally {
      if (!signal?.aborted) setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadStatus(controller.signal);
    return () => {
      controller.abort();
      activeAbortRef.current?.abort();
    };
  }, [loadStatus]);

  const allowedTasks = statusData?.allowedTasks || [];
  const isPatientScope = statusData?.roleScope === "patient_educational_only";
  const canAnalyzeOcr =
    !isPatientScope &&
    (allowedTasks.length === 0 || allowedTasks.includes("ocr_analysis"));

  const handleCancel = () => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    setIsBusy(false);
  };

  const pushResponse = (data) => {
    const entryId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setHistory((prev) => [{ id: entryId, response: data }, ...prev]);
  };

  const handleAnalyzeOcr = async (uploadId) => {
    if (!uploadId) return;
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    setIsBusy(true);
    setRequestError("");

    try {
      const data = await analyzePrescriptionOcrWithMedGemma(
        uploadId,
        {
          question: question.trim() || undefined,
          knownAllergies: context.knownAllergies,
          diagnosisText: context.diagnosisText,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      pushResponse(data);
    } catch (err) {
      const classified = classifyMedGemmaError(err);
      if (!classified.cancelled) {
        setRequestError(classified.message);
        addToast?.("OCR Analysis Failed", classified.message, "error");
      }
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
      setIsBusy(false);
    }
  };

  const handleSubmit = async () => {
    setRequestError("");

    if (taskType === "ocr_analysis" && selectedUploadId) {
      await handleAnalyzeOcr(selectedUploadId);
      return;
    }

    const hasInput =
      question.trim() ||
      documentText.trim() ||
      context.patientHistorySummary.trim() ||
      context.currentMedicines.length > 0;

    if (!hasInput) {
      setRequestError(
        "Enter a clinical question, paste a medical/lab document, or add medicines/history context before running analysis."
      );
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    setIsBusy(true);

    try {
      const payload = {
        taskType,
        question: question.trim() || undefined,
        documentTitle: documentTitle.trim() || undefined,
        documentText: documentText.trim() || undefined,
        context: {
          currentMedicines: context.currentMedicines,
          knownAllergies: context.knownAllergies,
          diagnosisText: context.diagnosisText.trim() || undefined,
          patientHistorySummary: context.patientHistorySummary.trim() || undefined,
        },
      };

      const isDocEndpoint =
        Boolean(documentText.trim()) &&
        ["document_summary", "lab_explanation", "prescription_interpretation"].includes(taskType);

      const data = isDocEndpoint
        ? await analyzeClinicalDocument(payload, { signal: controller.signal })
        : await queryMedGemmaClinical(payload, { signal: controller.signal });

      if (controller.signal.aborted) return;
      pushResponse(data);
    } catch (err) {
      const classified = classifyMedGemmaError(err);
      if (!classified.cancelled) {
        setRequestError(classified.message);
        addToast?.("Clinical AI Error", classified.message, "error");
      }
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
      setIsBusy(false);
    }
  };

  const handleApplyPreset = (preset) => {
    setTaskType(preset.taskType || "clinical_qa");
    setQuestion(preset.question || "");
    setDocumentText(preset.documentText || "");
    setDocumentTitle(preset.documentText ? preset.label : "");
    setContext({
      currentMedicines: preset.medicines || [],
      knownAllergies: preset.allergies || [],
      diagnosisText: preset.diagnosisText || "",
      patientHistorySummary: "",
    });
    setRequestError("");
  };

  const handleClearSession = () => {
    activeAbortRef.current?.abort();
    setHistory([]);
    setVerifications({});
    setQuestion("");
    setDocumentTitle("");
    setDocumentText("");
    setContext(INITIAL_CONTEXT);
    setRequestError("");
  };

  return (
    <div className="space-y-5">
      {/* Model Deployment Status */}
      <ModelStatusIndicator
        statusData={statusData}
        loading={loadingStatus}
        onRefresh={() => loadStatus()}
      />

      {statusError && (
        <div
          role="alert"
          className="rounded-xl border border-[#E58A78] bg-[#E58A78]/15 px-4 py-3 text-xs text-[#9C3D2B] dark:text-rose-200 flex items-center gap-2"
        >
          <AlertCircle size={15} className="shrink-0" />
          <span>{statusError}</span>
        </div>
      )}

      {/* Permanent Clinical Governance Disclaimer */}
      <SafetyWarningPanel showDeidentification={false} />

      {/* Split Workspace: Left Clinical Inputs & Context | Right Structured Responses */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 space-y-4">
          <ClinicalHistoryContext
            context={context}
            onChange={setContext}
            disabled={isBusy}
            isPatientScope={isPatientScope}
          />
          <DocumentAnalysisPanel
            documentText={documentText}
            documentTitle={documentTitle}
            onDocumentTextChange={setDocumentText}
            onDocumentTitleChange={setDocumentTitle}
            selectedUploadId={selectedUploadId}
            onSelectUploadId={(id) => {
              setSelectedUploadId(id);
              setTaskType("ocr_analysis");
            }}
            onAnalyzeSelectedOcr={handleAnalyzeOcr}
            canAnalyzeOcr={canAnalyzeOcr}
            isBusy={isBusy}
          />
        </div>

        <div className="lg:col-span-7 space-y-4">
          <ClinicalInputPanel
            taskType={taskType}
            onTaskTypeChange={setTaskType}
            question={question}
            onQuestionChange={setQuestion}
            allowedTasks={allowedTasks}
            onSubmit={handleSubmit}
            onCancel={handleCancel}
            onApplyPreset={handleApplyPreset}
            isBusy={isBusy}
            isPatientScope={isPatientScope}
          />

          {requestError && (
            <div
              role="alert"
              className="rounded-xl border border-[#E58A78] bg-[#E58A78]/15 px-4 py-3 text-xs font-medium text-[#9C3D2B] dark:text-rose-200 flex items-center gap-2"
            >
              <AlertCircle size={15} className="shrink-0" />
              <span>{requestError}</span>
            </div>
          )}

          {isBusy && (
            <div
              role="status"
              aria-live="polite"
              className="frost-panel rounded-2xl border border-[#2A7D75]/30 p-6 flex items-center gap-3"
            >
              <Loader2 size={20} className="animate-spin text-[#2A7D75] dark:text-[#7CD4CB] shrink-0" />
              <div>
                <p className="text-sm font-semibold text-[#0B192C] dark:text-white">
                  Running PHI de-identification, safety screening &amp; MedGemma inference...
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Checking deterministic drug interactions and institutional reference portals.
                </p>
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="flex items-center justify-between pt-1">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 tabular-nums">
                Session Results ({history.length}) — In-Memory Only
              </h2>
              <button
                type="button"
                onClick={handleClearSession}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Trash2 size={12} /> Clear Session
              </button>
            </div>
          )}

          {history.length === 0 && !isBusy ? (
            <div className="frost-panel rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-[#2A7D75]/10 text-[#2A7D75] dark:text-[#7CD4CB] flex items-center justify-center mx-auto">
                <BrainCircuit size={22} />
              </div>
              <h3 className="text-sm font-semibold text-[#0B192C] dark:text-white">
                Ready for MedGemma Clinical Intelligence
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                Ask a clinical question, paste a laboratory or discharge report, or select an
                existing Prescription OCR upload. Every response strictly separates supplied facts,
                extracted OCR data, curated references, and AI interpretation.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {history.map((entry) => (
                <AIResponsePanel
                  key={entry.id}
                  response={entry.response}
                  userRole={userRole}
                  verificationRecord={verifications[entry.id] || null}
                  onRecordVerification={(rec) =>
                    setVerifications((prev) => ({ ...prev, [entry.id]: rec }))
                  }
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
