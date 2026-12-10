// src/components/clinical-ai/ClinicalSummaryCard.jsx
import { CheckSquare, ClipboardList, FileText, Sparkles } from "lucide-react";

export default function ClinicalSummaryCard({
  userSuppliedFacts,
  documentExtractedFacts,
  aiInterpretation,
}) {
  return (
    <div className="space-y-3">
      {/* Layer 1: User-Supplied Clinical Facts */}
      {userSuppliedFacts && (
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/60 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardList size={15} className="text-slate-600 dark:text-slate-300" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                1. User-Supplied Facts (De-Identified)
              </h4>
            </div>
            <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              Clinician Input
            </span>
          </div>

          <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
            {userSuppliedFacts.question}
          </p>

          <div className="flex flex-wrap gap-1.5 pt-1">
            {(userSuppliedFacts.currentMedicines || []).map((med, idx) => (
              <span
                key={`med-${idx}`}
                className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border border-[#2A7D75]/25"
              >
                Rx: {med}
              </span>
            ))}
            {(userSuppliedFacts.knownAllergies || []).map((allergy, idx) => (
              <span
                key={`all-${idx}`}
                className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#E58A78]/15 text-[#9C3D2B] dark:text-[#F4B0A2] border border-[#E58A78]/35"
              >
                Allergy: {allergy}
              </span>
            ))}
            {userSuppliedFacts.diagnosisText && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                Context: {userSuppliedFacts.diagnosisText}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Layer 2: Document-Extracted / OCR Facts */}
      {documentExtractedFacts && (
        <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-indigo-950/25 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText size={15} className="text-indigo-700 dark:text-indigo-300" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-900 dark:text-indigo-200">
                2. Document-Extracted Facts (Read-Only)
              </h4>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {documentExtractedFacts.workflowLabel && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-white/80 dark:bg-slate-900/70 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-700">
                  OCR State: {documentExtractedFacts.workflowLabel}
                </span>
              )}
              {typeof documentExtractedFacts.ocrConfidence === "number" && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold tabular-nums bg-white/80 dark:bg-slate-900/70 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                  OCR {Math.round(documentExtractedFacts.ocrConfidence)}%
                </span>
              )}
            </div>
          </div>

          <p className="text-xs text-slate-700 dark:text-slate-200 font-medium">
            {documentExtractedFacts.originalFilename || documentExtractedFacts.documentTitle}
          </p>

          {documentExtractedFacts.pharmacistVerificationStatus && (
            <p className="text-[11px] text-indigo-900/80 dark:text-indigo-200/80">
              Pharmacist Verification:{" "}
              <strong>{documentExtractedFacts.pharmacistVerificationStatus.status}</strong> —
              Original OCR record is preserved unmodified; AI never auto-approves extracted medicines.
            </p>
          )}

          {(documentExtractedFacts.rawOcrText || documentExtractedFacts.textPreview) && (
            <pre className="whitespace-pre-wrap max-h-40 overflow-auto rounded-lg bg-white/80 dark:bg-slate-950/60 border border-indigo-200/70 dark:border-indigo-900/60 p-3 text-xs font-mono text-slate-700 dark:text-slate-200">
              {documentExtractedFacts.rawOcrText || documentExtractedFacts.textPreview}
            </pre>
          )}
        </div>
      )}

      {/* Layer 4: MedGemma AI-Generated Interpretation */}
      {aiInterpretation && (
        <div className="rounded-xl border border-[#2A7D75]/40 bg-white/95 dark:bg-slate-900/85 p-4 space-y-3 shadow-soft">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
                4. AI-Generated Clinical Interpretation (MedGemma)
              </h4>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
              AI-Generated · Pending Clinician Verification
            </span>
          </div>

          <p className="text-sm text-[#0B192C] dark:text-slate-100 leading-relaxed">
            {aiInterpretation.summary}
          </p>

          {aiInterpretation.evidencePoints?.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Grounded Input Points
              </p>
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-200 list-disc list-inside">
                {aiInterpretation.evidencePoints.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            </div>
          )}

          {aiInterpretation.clinicalConsiderations?.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Clinical Considerations for Professional Review
              </p>
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-200 list-disc list-inside">
                {aiInterpretation.clinicalConsiderations.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            </div>
          )}

          {aiInterpretation.recommendedVerificationSteps?.length > 0 && (
            <div className="rounded-lg bg-[#2A7D75]/10 border border-[#2A7D75]/25 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#1F635C] dark:text-[#7CD4CB] flex items-center gap-1.5 mb-1">
                <CheckSquare size={13} />
                Recommended Clinician Verification Steps
              </p>
              <ul className="space-y-1 text-xs text-slate-800 dark:text-slate-100 list-disc list-inside">
                {aiInterpretation.recommendedVerificationSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            </div>
          )}

          {aiInterpretation.cautions?.length > 0 && (
            <div className="rounded-lg bg-[#E58A78]/15 border border-[#E58A78]/40 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#9C3D2B] dark:text-[#F4B0A2] mb-1">
                Clinical Cautions &amp; Safety Flags
              </p>
              <ul className="space-y-1 text-xs text-[#7D2B1D] dark:text-rose-100 list-disc list-inside">
                {aiInterpretation.cautions.map((c, idx) => (
                  <li key={idx}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {aiInterpretation.limitations?.length > 0 && (
            <div className="pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                Limitations
              </p>
              <ul className="space-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 list-disc list-inside">
                {aiInterpretation.limitations.map((lim, idx) => (
                  <li key={idx}>{lim}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
