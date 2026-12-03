// src/components/clinical-ai/ModelStatusIndicator.jsx
import { AlertCircle, CheckCircle2, Cpu, RefreshCw, ServerOff } from "lucide-react";
import { getModelStatusMeta } from "../../api/medgemma";

const TONE_CLASSES = {
  teal: "bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border-[#2A7D75]/30",
  amber: "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300/80 dark:border-amber-700/60",
  coral: "bg-[#E58A78]/15 text-[#9C3D2B] dark:text-[#F4B0A2] border-[#E58A78]/40",
  slate: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700",
};

export default function ModelStatusIndicator({
  statusData,
  loading = false,
  onRefresh,
  compact = false,
}) {
  const modelStatus = statusData?.modelStatus || "MODEL_NOT_CONFIGURED";
  const meta = getModelStatusMeta(modelStatus);
  const toneClass = TONE_CLASSES[meta.tone] || TONE_CLASSES.slate;
  const isConfigured = Boolean(statusData?.configured);

  if (compact) {
    return (
      <div
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold ${toneClass}`}
        role="status"
        aria-live="polite"
      >
        {isConfigured ? (
          <CheckCircle2 size={14} className="shrink-0" />
        ) : (
          <ServerOff size={14} className="shrink-0" />
        )}
        <span>{loading ? "Checking MedGemma..." : meta.label}</span>
        {statusData?.model && (
          <span className="font-mono text-[11px] opacity-80 hidden sm:inline">
            {statusData.model}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`frost-panel rounded-2xl border p-4 ${toneClass}`}
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-current/15 flex items-center justify-center shrink-0 mt-0.5">
            {isConfigured ? (
              <Cpu size={18} />
            ) : modelStatus === "MODEL_NOT_CONFIGURED" ? (
              <ServerOff size={18} />
            ) : (
              <AlertCircle size={18} />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider">
                {loading ? "Checking Model Deployment..." : meta.label}
              </span>
              <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-white/75 dark:bg-slate-900/60 border border-current/15">
                {statusData?.model || "google/medgemma-1.5-4b-it"}
              </span>
              {statusData?.providerType && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/60 dark:bg-slate-900/50 border border-current/15">
                  Provider: {statusData.providerType}
                </span>
              )}
            </div>
            <p className="text-xs mt-1 opacity-90 leading-relaxed">{meta.description}</p>
            {!isConfigured && Array.isArray(statusData?.missingConfiguration) && statusData.missingConfiguration.length > 0 && (
              <ul className="mt-2 space-y-1 text-[11px] list-disc list-inside opacity-90">
                {statusData.missingConfiguration.map((item, idx) => (
                  <li key={idx} className="font-mono break-words">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white/80 dark:bg-slate-900/70 border border-current/20 hover:bg-white dark:hover:bg-slate-900 transition-colors disabled:opacity-50 shrink-0"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            Refresh Status
          </button>
        )}
      </div>
    </div>
  );
}
