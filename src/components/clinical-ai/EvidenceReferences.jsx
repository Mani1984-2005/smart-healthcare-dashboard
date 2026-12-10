// src/components/clinical-ai/EvidenceReferences.jsx
import { BookOpen, ExternalLink, Info, ShieldAlert } from "lucide-react";

const RISK_STYLES = {
  critical: "bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-700",
  high: "bg-[#E58A78]/20 text-[#9C3D2B] dark:text-[#F4B0A2] border-[#E58A78]/50",
  medium: "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300/70",
  low: "bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border-[#2A7D75]/30",
};

function isSafeExternalHttps(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export default function EvidenceReferences({ retrievedEvidence, rejectedModelCitationCount = 0 }) {
  if (!retrievedEvidence) return null;

  const {
    verificationNotice,
    references = [],
    drugSafetyFindings = null,
  } = retrievedEvidence;

  const riskLevel = drugSafetyFindings?.riskLevel || "low";

  return (
    <div className="space-y-3">
      {/* Deterministic Drug Safety KB Section (Strictly Non-AI) */}
      {drugSafetyFindings && drugSafetyFindings.recognizedMedicineCount > 0 && (
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
                Deterministic Drug Safety Check (Hospital KB — Non-AI)
              </h4>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold uppercase ${
                RISK_STYLES[riskLevel] || RISK_STYLES.low
              }`}
            >
              Risk: {riskLevel}
            </span>
          </div>

          {drugSafetyFindings.allergyWarnings?.length > 0 && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-2.5 space-y-1">
              <p className="text-[11px] font-bold uppercase text-rose-800 dark:text-rose-200">
                Allergy Contraindications ({drugSafetyFindings.allergyWarnings.length})
              </p>
              {drugSafetyFindings.allergyWarnings.map((w, idx) => (
                <p key={idx} className="text-xs text-rose-900 dark:text-rose-100">
                  <strong>{w.medicineName}</strong>: {w.description}
                </p>
              ))}
            </div>
          )}

          {drugSafetyFindings.interactions?.length > 0 && (
            <div className="rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 p-2.5 space-y-1">
              <p className="text-[11px] font-bold uppercase text-amber-800 dark:text-amber-200">
                Potential Drug-Drug Interactions ({drugSafetyFindings.interactions.length})
              </p>
              {drugSafetyFindings.interactions.map((inter, idx) => (
                <p key={idx} className="text-xs text-amber-950 dark:text-amber-100">
                  <strong>
                    {inter.medicineA} + {inter.medicineB}
                  </strong>{" "}
                  ({inter.severity}): {inter.description}
                </p>
              ))}
            </div>
          )}

          {drugSafetyFindings.contraindications?.length > 0 && (
            <div className="rounded-lg bg-[#E58A78]/15 border border-[#E58A78]/40 p-2.5 space-y-1">
              <p className="text-[11px] font-bold uppercase text-[#9C3D2B] dark:text-[#F4B0A2]">
                Condition Contraindications ({drugSafetyFindings.contraindications.length})
              </p>
              {drugSafetyFindings.contraindications.map((c, idx) => (
                <p key={idx} className="text-xs text-[#7D2B1D] dark:text-rose-100">
                  <strong>{c.medicineName}</strong> ({c.condition}): {c.description}
                </p>
              ))}
            </div>
          )}

          {drugSafetyFindings.highRiskMedicines?.length > 0 && (
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5 space-y-1">
              <p className="text-[11px] font-bold uppercase text-slate-700 dark:text-slate-200">
                High-Risk / Narrow Therapeutic Index Medicines
              </p>
              {drugSafetyFindings.highRiskMedicines.map((hr, idx) => (
                <p key={idx} className="text-xs text-slate-700 dark:text-slate-200">
                  <strong>{hr.medicineName}</strong>: {hr.reason}
                </p>
              ))}
            </div>
          )}

          {!drugSafetyFindings.hasFindings && (
            <p className="text-xs text-slate-600 dark:text-slate-300">
              No pairwise interactions, duplicates, or documented allergy conflicts were detected in
              the local deterministic catalog for the{" "}
              <strong className="tabular-nums">{drugSafetyFindings.recognizedMedicineCount}</strong>{" "}
              recognized medicine(s). Confirm against full pharmacy formulary.
            </p>
          )}
        </div>
      )}

      {/* Curated Authoritative Clinical References */}
      <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/60 p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
              Evidence &amp; Institutional Reference Sources
            </h4>
          </div>
          <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
            Not Externally Verified (Live Search Off)
          </span>
        </div>

        <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70 px-3 py-2 flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
          <Info size={14} className="shrink-0 mt-0.5 text-[#2A7D75] dark:text-[#7CD4CB]" />
          <span>{verificationNotice}</span>
        </div>

        {rejectedModelCitationCount > 0 && (
          <p className="text-[11px] text-amber-800 dark:text-amber-300 font-medium">
            {rejectedModelCitationCount} unverified model-generated citation(s) were stripped and
            not displayed.
          </p>
        )}

        {references.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No curated institutional portal matched the current query terms. Consult WHO, CDSCO,
            ICMR, or hospital clinical guidelines directly.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
            {references.map((ref) => {
              const safeUrl = isSafeExternalHttps(ref.url);
              return (
                <li key={ref.id} className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#0B192C] dark:text-white">
                      {ref.title}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {ref.organization} · Updated {ref.publishedOrUpdated}
                    </p>
                  </div>
                  {safeUrl && (
                    <a
                      href={ref.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-[#2A7D75] dark:text-[#7CD4CB] bg-[#2A7D75]/10 hover:bg-[#2A7D75]/20 transition-colors shrink-0"
                    >
                      Source <ExternalLink size={11} />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
