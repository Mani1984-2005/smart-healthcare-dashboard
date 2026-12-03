// src/components/clinical-ai/ConfidenceIndicator.jsx
import { Gauge, HelpCircle } from "lucide-react";

const LEVEL_STYLES = {
  high: {
    badge: "bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border-[#2A7D75]/30",
    bar: "bg-[#2A7D75]",
    widthClass: "w-11/12",
    label: "High AI Confidence (Verify)",
  },
  medium: {
    badge: "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300/70 dark:border-amber-700/60",
    bar: "bg-amber-500",
    widthClass: "w-7/12",
    label: "Moderate Confidence — Verify Context",
  },
  low: {
    badge: "bg-[#E58A78]/15 text-[#9C3D2B] dark:text-[#F4B0A2] border-[#E58A78]/40",
    bar: "bg-[#E58A78]",
    widthClass: "w-4/12",
    label: "Low Confidence — High Uncertainty",
  },
};

export default function ConfidenceIndicator({
  confidenceLevel = null,
  uncertaintyIndicators = [],
  ocrConfidence = null,
}) {
  if (!confidenceLevel && typeof ocrConfidence !== "number") {
    return null;
  }

  const normalizedLevel = String(confidenceLevel || "").toLowerCase();
  const cfg = LEVEL_STYLES[normalizedLevel] || LEVEL_STYLES.low;

  return (
    <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/75 dark:bg-slate-900/60 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge size={15} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
          <span className="text-xs font-semibold text-[#0B192C] dark:text-white">
            Confidence &amp; Uncertainty Signals
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {confidenceLevel && (
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-lg border text-[11px] font-semibold ${cfg.badge}`}
            >
              {cfg.label}
            </span>
          )}
          {typeof ocrConfidence === "number" && (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-semibold tabular-nums text-slate-700 dark:text-slate-200">
              Source OCR: {Math.round(ocrConfidence)}%
            </span>
          )}
        </div>
      </div>

      {confidenceLevel && (
        <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
          <div className={`h-full rounded-full transition-all ${cfg.bar} ${cfg.widthClass}`} />
        </div>
      )}

      {Array.isArray(uncertaintyIndicators) && uncertaintyIndicators.length > 0 && (
        <div className="pt-1">
          <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1 mb-1">
            <HelpCircle size={12} className="text-amber-600 dark:text-amber-400" />
            Uncertainty &amp; Missing Clinical Context
          </p>
          <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300 list-disc list-inside">
            {uncertaintyIndicators.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
