// FILE PATH: src/pages/ClinicalAssistantPage.jsx
//
// Clinician-facing Clinical Decision Support page wired to
// /api/clinical-assistant/status and /api/clinical-assistant/query.
//
// SAFETY RULES:
//  - Every response is marked as an unverified advisory suggestion
//    (never an autonomous diagnosis or prescription).
//  - Displays active provider readiness (MedGemma vs deterministic safety rules).
//  - Uses AbortController cleanup on unmount and never persists clinical data in browser storage.

import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  Info,
  RefreshCw,
  Send,
  Shield,
  Stethoscope,
} from "lucide-react";

import { PageHeader, Button, EmptyState } from "../components/ui";
import {
  CLINICAL_AI_DISCLAIMER,
  fetchClinicalAssistantStatus,
  queryClinicalAssistant,
} from "../api/clinicalAssistant";

const QUICK_PROMPTS = [
  {
    label: "Interaction check",
    query:
      "Review the current medicine list for clinically significant drug-drug interactions and monitoring priorities.",
  },
  {
    label: "Allergy & cross-reactivity",
    query:
      "Check whether any of the listed medicines conflict with the documented allergies or require safer alternatives to consider.",
  },
  {
    label: "High-risk monitoring",
    query:
      "Identify high-risk or narrow therapeutic index medicines in this regimen and outline key safety checks before prescribing.",
  },
];

const CONFIDENCE_BADGE_STYLES = {
  high: "bg-emerald-50 text-emerald-700 border-emerald-200",
  medium: "bg-amber-50 text-amber-700 border-amber-200",
  low: "bg-rose-50 text-rose-700 border-rose-200",
};

function classifySafeAssistantError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  const code = String(err?.data?.error?.code || err?.code || "").toUpperCase();

  if (status === 401) {
    return "Authentication required. Please sign in with a clinician account to use Clinical AI.";
  }
  if (status === 403) {
    return "Access denied. Your current role does not have permission to use Clinical Decision Support.";
  }
  if (code === "AUTH_REQUIRED") {
    return "Clinical AI is locked until production identity authentication is configured.";
  }
  if (code === "DATABASE_UNAVAILABLE") {
    return "The clinical database is temporarily unavailable. Please retry once database connectivity is restored.";
  }
  if (status === 400 || status === 422) {
    const safeMsg = String(err?.data?.error?.message || err?.message || "").trim();
    if (safeMsg && safeMsg.length <= 200) return safeMsg;
    return "Please check your clinical query details and try again.";
  }
  if (status === 502 || status === 503 || status === 504 || status === null) {
    return "Unable to reach the Clinical AI service. Verify the backend server is running and retry.";
  }
  return "Clinical AI could not process this request right now. Please try again shortly.";
}

export default function ClinicalAssistantPage({ addToast }) {
  const location = useLocation();
  const prefill = location.state || null;

  const [statusInfo, setStatusInfo] = useState(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");

  const [queryText, setQueryText] = useState(prefill?.prefillQuery || "");
  const [currentMedicines, setCurrentMedicines] = useState(
    Array.isArray(prefill?.prefillMedicines)
      ? prefill.prefillMedicines.join(", ")
      : prefill?.prefillMedicines || ""
  );
  const [knownAllergies, setKnownAllergies] = useState(
    Array.isArray(prefill?.prefillAllergies)
      ? prefill.prefillAllergies.join(", ")
      : prefill?.prefillAllergies || ""
  );
  const [diagnosisText, setDiagnosisText] = useState(prefill?.prefillDiagnosis || "");

  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [queryError, setQueryError] = useState("");
  const [statusReloadTick, setStatusReloadTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setStatusLoading(true);
    setStatusError("");

    fetchClinicalAssistantStatus({ signal: controller.signal })
      .then((data) => {
        if (!active) return;
        setStatusInfo(data);
      })
      .catch((err) => {
        if (!active || err?.name === "AbortError") return;
        setStatusInfo(null);
        setStatusError(classifySafeAssistantError(err));
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [statusReloadTick]);

  async function handleSubmit(e) {
    e?.preventDefault?.();
    const trimmed = queryText.trim();
    if (!trimmed) {
      setQueryError("Enter a clinical question before submitting.");
      return;
    }

    setSubmitting(true);
    setQueryError("");

    try {
      const result = await queryClinicalAssistant({
        query: trimmed,
        sessionId: sessionId || undefined,
        currentMedicines,
        knownAllergies,
        diagnosisText,
      });

      if (result?.sessionId) {
        setSessionId(result.sessionId);
      }

      setMessages((prev) => [
        {
          id: `${Date.now()}-${prev.length}`,
          question: trimmed,
          submittedAt: new Date().toISOString(),
          response: result,
        },
        ...prev,
      ]);
      setQueryText("");
      addToast?.(
        "Clinical suggestion generated",
        "Review all findings independently before taking clinical action.",
        "info"
      );
    } catch (err) {
      if (err?.name === "AbortError") return;
      const safeMessage = classifySafeAssistantError(err);
      setQueryError(safeMessage);
      addToast?.("Clinical AI unavailable", safeMessage, "error");
    } finally {
      setSubmitting(false);
    }
  }

  function handleNewSession() {
    setSessionId(null);
    setMessages([]);
    setQueryError("");
  }

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6 animate-fadeIn">
      <PageHeader
        title="Clinical AI Decision Support"
        subtitle="MedGemma clinical decision support with deterministic drug-safety guardrails and automatic PII de-identification"
        icon={<Stethoscope size={20} />}
        actions={
          <div className="flex items-center gap-2">
            {statusInfo && (
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${
                  statusInfo.medgemmaConfigured
                    ? "bg-emerald-50/90 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
                    : "bg-primary-50/90 text-primary-700 border-primary-200/80 dark:bg-primary-500/15 dark:text-primary-300 dark:border-primary-500/30"
                }`}
              >
                <Shield size={13} />
                {statusInfo.medgemmaConfigured
                  ? `MedGemma Ready (${statusInfo.medgemmaModel})`
                  : `Safety Rules Mode (${statusInfo.activeProvider})`}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setStatusReloadTick((t) => t + 1)}
              disabled={statusLoading}
              aria-label="Refresh provider status"
            >
              <RefreshCw size={14} />
            </Button>
          </div>
        }
      />

      {/* Mandatory clinical safety disclaimer — permanently visible */}
      <div
        role="note"
        className="flex items-start gap-3 p-4 rounded-2xl bg-amber-50/90 dark:bg-amber-500/12 border border-amber-200/80 dark:border-amber-500/30 text-amber-950 dark:text-amber-200 backdrop-blur-md"
      >
        <AlertTriangle size={20} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
        <div className="text-sm space-y-1">
          <p className="font-semibold">
            Unverified Clinical Advisory — Human Clinician Verification Required
          </p>
          <p className="text-xs leading-relaxed">
            {statusInfo?.safetyDisclaimer || CLINICAL_AI_DISCLAIMER}
          </p>
          <p className="text-xs text-amber-800 dark:text-amber-300/90">
            Patient identifiers are automatically redacted before any MedGemma inference request
            leaves the server. Do not enter patient names, phone numbers, or national IDs.
          </p>
        </div>
      </div>

      {statusError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-rose-50/90 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 text-rose-900 dark:text-rose-200 text-sm"
        >
          <span>{statusError}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setStatusReloadTick((t) => t + 1)}
          >
            Retry Status
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Clinical Query Composer */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-2 frost-panel rounded-2xl p-6 space-y-4 self-start"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Clinical Context & Question
            </h2>
            {sessionId && (
              <button
                type="button"
                onClick={handleNewSession}
                className="text-xs font-semibold text-primary-600 dark:text-primary-400 hover:underline"
              >
                New Session
              </button>
            )}
          </div>

          {prefill?.source === "prescription-ocr" && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-primary-50/90 dark:bg-primary-500/15 border border-primary-200/80 dark:border-primary-500/30 text-xs text-primary-900 dark:text-primary-200">
              <Info size={14} className="shrink-0 mt-0.5 text-primary-600 dark:text-primary-300" />
              <span>
                Pre-populated with non-identifying medicine and diagnosis fields from Prescription
                OCR. Verify every field against the original document before submitting.
              </span>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">
              Current Medicines (comma-separated)
            </label>
            <input
              type="text"
              value={currentMedicines}
              onChange={(e) => setCurrentMedicines(e.target.value)}
              placeholder="e.g., Warfarin 5mg, Aspirin 75mg, Metformin 500mg"
              className="aura-input w-full px-3.5 py-2.5 text-sm rounded-xl"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">
              Known Allergies (comma-separated)
            </label>
            <input
              type="text"
              value={knownAllergies}
              onChange={(e) => setKnownAllergies(e.target.value)}
              placeholder="e.g., Penicillin, Sulfa drugs"
              className="aura-input w-full px-3.5 py-2.5 text-sm rounded-xl"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">
              Working Diagnosis / Indication (optional)
            </label>
            <input
              type="text"
              value={diagnosisText}
              onChange={(e) => setDiagnosisText(e.target.value)}
              placeholder="e.g., Atrial fibrillation, Type 2 diabetes"
              className="aura-input w-full px-3.5 py-2.5 text-sm rounded-xl"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">
              Clinical Question
            </label>
            <textarea
              rows={4}
              maxLength={2000}
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Ask about drug interactions, contraindications, dosage precautions, or monitoring parameters..."
              className="aura-input w-full px-3.5 py-2.5 text-sm rounded-xl"
            />
            <div className="flex flex-wrap gap-1.5 mt-2">
              {QUICK_PROMPTS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setQueryText(preset.query)}
                  className="selector-pill px-3 py-1 text-xs font-medium rounded-full text-slate-700 dark:text-slate-200 hover:text-primary-700 dark:hover:text-primary-300"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {queryError && (
            <p
              role="alert"
              className="text-xs font-medium text-rose-700 dark:text-rose-200 bg-rose-50/90 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 rounded-xl p-3"
            >
              {queryError}
            </p>
          )}

          <Button
            type="submit"
            disabled={submitting || !queryText.trim()}
            loading={submitting}
            fullWidth
          >
            <Send size={14} />
            {submitting ? "Evaluating Clinical Context…" : "Request Clinical Advisory"}
          </Button>

          {statusInfo && (
            <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
              <div className="flex justify-between">
                <span>Active provider</span>
                <span className="font-mono text-slate-700 dark:text-slate-200">
                  {statusInfo.activeProvider}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Fallback safety engine</span>
                <span className="font-mono text-slate-700 dark:text-slate-200">
                  {statusInfo.fallbackProvider}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Human review enforced</span>
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                  <Check size={12} /> Always required
                </span>
              </div>
            </div>
          )}
        </form>

        {/* Structured Clinical Advisory Feed */}
        <div className="lg:col-span-3 space-y-4">
          {messages.length === 0 ? (
            <div className="frost-panel rounded-2xl p-8">
              <EmptyState
                icon={<Stethoscope size={24} />}
                title="No clinical advisory requests yet"
                description="Submit a de-identified clinical question on the left to review drug-interaction safety rules or MedGemma decision-support guidance."
              />
            </div>
          ) : (
            messages.map((item) => {
              const res = item.response || {};
              const assessment = res.structuredAssessment || null;
              const confidence = assessment?.confidenceLevel || "medium";
              const confidenceStyle =
                CONFIDENCE_BADGE_STYLES[confidence] || CONFIDENCE_BADGE_STYLES.medium;

              return (
                <article
                  key={item.id}
                  className="frost-panel rounded-2xl p-6 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200/60 dark:border-slate-700/60">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Clinician Question
                      </p>
                      <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                        {item.question}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2.5 py-0.5 rounded-full border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold">
                        Unverified Suggestion
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-mono">
                        {res.provider || "clinical-ai"}
                      </span>
                      {assessment?.confidenceLevel && (
                        <span
                          className={`px-2.5 py-0.5 rounded-full border text-xs font-medium ${confidenceStyle}`}
                        >
                          Confidence: {assessment.confidenceLevel}
                        </span>
                      )}
                    </div>
                  </div>

                  {res.fallbackUsed && (
                    <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 text-xs text-amber-900 dark:text-amber-200">
                      MedGemma was unavailable or returned an unverified payload; deterministic
                      clinical safety rules generated this advisory response instead.
                    </div>
                  )}

                  {assessment ? (
                    <div className="space-y-3 text-sm">
                      <div>
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Advisory Summary
                        </h3>
                        <p className="text-slate-800 dark:text-slate-100 leading-relaxed">
                          {assessment.summary}
                        </p>
                      </div>

                      {assessment.cautions?.length > 0 && (
                        <div className="p-3.5 rounded-xl bg-rose-50/90 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30">
                          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-rose-800 dark:text-rose-200 mb-1">
                            Clinical Cautions to Verify
                          </h4>
                          <ul className="list-disc pl-4 space-y-1 text-xs text-rose-900 dark:text-rose-100">
                            {assessment.cautions.map((c, idx) => (
                              <li key={idx}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {assessment.evidencePoints?.length > 0 && (
                        <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-700/60">
                          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-1">
                            Evidence & Context Points
                          </h4>
                          <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700 dark:text-slate-200">
                            {assessment.evidencePoints.map((pt, idx) => (
                              <li key={idx}>{pt}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {assessment.uncertaintyIndicators?.length > 0 && (
                        <div className="p-3.5 rounded-xl bg-amber-50/80 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30">
                          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-200 mb-1">
                            Uncertainty & Missing Context
                          </h4>
                          <ul className="list-disc pl-4 space-y-1 text-xs text-amber-900 dark:text-amber-100">
                            {assessment.uncertaintyIndicators.map((u, idx) => (
                              <li key={idx}>{u}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100 leading-relaxed bg-white/75 dark:bg-slate-900/50 rounded-xl p-4 border border-slate-200/70 dark:border-slate-700/60">
                      {res.answer || "No advisory text returned."}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200/60 dark:border-slate-700/60 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {res.deidentification?.redactionCount > 0
                        ? `PII redacted before inference (${res.deidentification.redactedCategories?.join(", ")})`
                        : "No patient identifiers detected in prompt"}
                    </span>
                    <span className="font-medium">
                      {res.verificationStatus === "unverified_suggestion"
                        ? "Clinician sign-off required"
                        : "Advisory only"}
                    </span>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
