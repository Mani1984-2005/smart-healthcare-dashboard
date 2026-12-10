// src/components/clinical-ai/AIResponsePanel.jsx
import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  ServerOff,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import ConfidenceIndicator from "./ConfidenceIndicator";
import SafetyWarningPanel from "./SafetyWarningPanel";
import ClinicalSummaryCard from "./ClinicalSummaryCard";
import EvidenceReferences from "./EvidenceReferences";
import { buildClinicianVerificationState } from "../../api/medgemma";

export default function AIResponsePanel({
  response,
  userRole = "Clinician",
  verificationRecord = null,
  onRecordVerification,
}) {
  const [verificationNote, setVerificationNote] = useState("");

  if (!response) return null;

  const isModelNotConfigured = response.modelStatus === "MODEL_NOT_CONFIGURED";
  const isModelFailure =
    !isModelNotConfigured && response.modelStatus !== "SUCCESS" && !response.aiInterpretation;

  const handleAcknowledge = (status) => {
    const rec = buildClinicianVerificationState({
      reviewerRole: userRole,
      note: verificationNote,
      status,
    });
    onRecordVerification?.(rec);
  };

  return (
    <div className="frost-panel rounded-2xl border border-slate-200/80 dark:border-slate-700/70 p-4 sm:p-5 space-y-4">
      {/* Response Metadata Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-700/60">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
            {response.statusLabel || "Clinical Intelligence Result"}
          </span>
          {response.meta?.model && (
            <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
              {response.meta.model}
            </span>
          )}
          {response.meta?.taskType && (
            <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB]">
              {response.meta.taskType.replace(/_/g, " ")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          {typeof response.meta?.latencyMs === "number" && response.meta.latencyMs > 0 && (
            <span className="inline-flex items-center gap-1">
              <Clock size={12} /> {response.meta.latencyMs} ms
            </span>
          )}
          {response.meta?.generatedAt && (
            <span>{new Date(response.meta.generatedAt).toLocaleTimeString()}</span>
          )}
        </div>
      </div>

      {/* Honest MODEL NOT CONFIGURED Banner — never fakes AI output */}
      {isModelNotConfigured && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3"
        >
          <ServerOff size={18} className="text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-xs font-bold uppercase tracking-wider text-amber-900 dark:text-amber-200">
              MODEL NOT CONFIGURED — No MedGemma Output Generated
            </p>
            <p className="text-xs text-amber-900/90 dark:text-amber-100/90 leading-relaxed">
              {response.modelNotice}
            </p>
            <p className="text-[11px] text-amber-800/85 dark:text-amber-200/80">
              Non-AI deterministic drug safety screening and institutional reference portals are
              shown separately below for clinician review.
            </p>
          </div>
        </div>
      )}

      {/* Honest Model Error / Safety Rejection Notice */}
      {isModelFailure && (
        <div
          role="alert"
          className="rounded-xl border border-[#E58A78] dark:border-rose-700/70 bg-[#E58A78]/15 dark:bg-rose-950/40 p-4 flex items-start gap-3"
        >
          <ShieldAlert size={18} className="text-[#9C3D2B] dark:text-rose-300 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-xs font-bold uppercase tracking-wider text-[#9C3D2B] dark:text-rose-200">
              {response.statusLabel} ({response.errorCode || response.modelStatus})
            </p>
            <p className="text-xs text-[#7D2B1D] dark:text-rose-100 leading-relaxed">
              {response.modelNotice}
            </p>
          </div>
        </div>
      )}

      {/* Safety Warnings, Red Flags, Prompt Injection & PHI Shield */}
      <SafetyWarningPanel disclaimer={response.disclaimer} safety={response.safety} />

      {/* AI Confidence + Source OCR Confidence + Uncertainty */}
      <ConfidenceIndicator
        confidenceLevel={response.aiInterpretation?.confidenceLevel}
        uncertaintyIndicators={
          response.aiInterpretation?.uncertaintyIndicators ||
          response.safety?.missingContextHints ||
          []
        }
        ocrConfidence={response.documentExtractedFacts?.ocrConfidence ?? null}
      />

      {/* Layers 1, 2, and 4 */}
      <ClinicalSummaryCard
        userSuppliedFacts={response.userSuppliedFacts}
        documentExtractedFacts={response.documentExtractedFacts}
        aiInterpretation={response.aiInterpretation}
      />

      {/* Layer 3: Curated Evidence References + Deterministic Drug Safety */}
      <EvidenceReferences
        retrievedEvidence={response.retrievedEvidence}
        rejectedModelCitationCount={response.aiInterpretation?.rejectedModelCitationCount || 0}
      />

      {/* Clinician Human-in-the-Loop Verification Acknowledgment (session-only, non-mutating) */}
      {response.aiInterpretation && (
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-slate-50/80 dark:bg-slate-900/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserCheck size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
                Clinician Human Verification Control
              </h4>
            </div>
            {verificationRecord ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-semibold bg-[#2A7D75]/15 text-[#1F635C] dark:text-[#7CD4CB] border border-[#2A7D75]/30">
                <CheckCircle2 size={12} />
                {verificationRecord.status === "verified_by_clinician"
                  ? `Reviewed by ${verificationRecord.reviewerRole}`
                  : `Flagged for Follow-Up by ${verificationRecord.reviewerRole}`}
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                Pending Clinician Verification
              </span>
            )}
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300">
            Recording verification acknowledges clinician review in this session only. It never
            creates prescriptions, modifies patient records, or approves pharmacy dispensing.
          </p>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={verificationNote}
              onChange={(e) => setVerificationNote(e.target.value)}
              placeholder="Optional clinician review note (e.g., Confirmed INR and allergy chart)"
              maxLength={300}
              className="flex-1 px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleAcknowledge("verified_by_clinician")}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#2A7D75] hover:bg-[#236B64] text-white transition-colors"
              >
                Mark Clinician Reviewed
              </button>
              <button
                type="button"
                onClick={() => handleAcknowledge("flagged_for_review")}
                className="px-3 py-2 rounded-xl text-xs font-semibold border border-[#E58A78]/60 text-[#9C3D2B] dark:text-[#F4B0A2] hover:bg-[#E58A78]/15 transition-colors"
              >
                Flag Concern
              </button>
            </div>
          </div>

          {verificationRecord?.note && (
            <p className="text-[11px] text-slate-600 dark:text-slate-300">
              Note recorded at {new Date(verificationRecord.acknowledgedAt).toLocaleTimeString()}:{" "}
              <span className="font-medium">{verificationRecord.note}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
