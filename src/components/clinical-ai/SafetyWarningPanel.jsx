// src/components/clinical-ai/SafetyWarningPanel.jsx
import { AlertTriangle, ShieldAlert, ShieldCheck, Siren } from "lucide-react";
import { MEDGEMMA_MANDATORY_DISCLAIMER } from "../../api/medgemma";

export default function SafetyWarningPanel({
  disclaimer = MEDGEMMA_MANDATORY_DISCLAIMER,
  safety = null,
  showDeidentification = true,
}) {
  const urgentRedFlags = safety?.urgentRedFlags || [];
  const promptInjectionDetected = Boolean(safety?.promptInjectionDetected);
  const deid = safety?.deidentification || null;

  return (
    <div className="space-y-2.5">
      {/* Mandatory Clinical Governance Banner (always visible) */}
      <div
        role="note"
        className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 flex items-start gap-3"
      >
        <AlertTriangle size={17} className="text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wider text-amber-900 dark:text-amber-200">
            Clinical Decision-Support Notice — Mandatory Human Verification
          </p>
          <p className="text-xs text-amber-900/90 dark:text-amber-100/90 mt-0.5 leading-relaxed">
            {disclaimer}
          </p>
        </div>
      </div>

      {/* Urgent Clinical Red-Flag Triage Alert */}
      {urgentRedFlags.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-[#E58A78] dark:border-rose-600/70 bg-[#E58A78]/15 dark:bg-rose-950/45 px-4 py-3 flex items-start gap-3"
        >
          <Siren size={18} className="text-[#9C3D2B] dark:text-rose-300 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#9C3D2B] dark:text-rose-200">
              Urgent Clinical Red-Flag Indicators Detected — Escalate to Clinician Immediately
            </p>
            <ul className="space-y-1 text-xs text-[#7D2B1D] dark:text-rose-100">
              {urgentRedFlags.map((flag) => (
                <li key={flag.id}>
                  <span className="font-semibold">{flag.label}:</span> {flag.guidance}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Prompt-Injection Neutralization Notice */}
      {promptInjectionDetected && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 dark:border-rose-700/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 flex items-start gap-2.5"
        >
          <ShieldAlert size={16} className="text-rose-700 dark:text-rose-300 shrink-0 mt-0.5" />
          <div className="text-xs text-rose-900 dark:text-rose-100">
            <span className="font-semibold">Prompt-injection directives neutralized:</span>{" "}
            Untrusted override phrases inside the submitted text were stripped prior to model
            invocation. Safety guardrails and clinician verification remain enforced.
          </div>
        </div>
      )}

      {/* PHI / PII De-identification Verification Summary */}
      {showDeidentification && deid && deid.redactionCount > 0 && (
        <div className="rounded-xl border border-[#2A7D75]/30 bg-[#2A7D75]/10 px-3.5 py-2 flex items-center gap-2 text-xs text-[#1F635C] dark:text-[#8BE0D7]">
          <ShieldCheck size={15} className="shrink-0" />
          <span>
            Privacy shield redacted{" "}
            <strong className="tabular-nums">{deid.redactionCount}</strong> sensitive identifier
            {deid.redactionCount === 1 ? "" : "s"} ({deid.redactedCategories.join(", ")}) before
            constructing the MedGemma request.
          </span>
        </div>
      )}
    </div>
  );
}
