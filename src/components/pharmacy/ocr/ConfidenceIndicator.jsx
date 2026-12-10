// src/components/pharmacy/ocr/ConfidenceIndicator.jsx
//
// Displays transparent confidence indicators aligned with workflow triage tiers:
//   High:        90-100% (Teal #2A7D75)
//   Medium:      70-89%  (Amber)
//   Low:         <70%    (Coral #E58A78 / Red)
//   Unavailable: null    (Neutral slate — never invents a score)

import React from 'react';

export function getConfidenceMeta(percentage) {
  if (percentage === null || percentage === undefined || Number.isNaN(Number(percentage))) {
    return {
      tier: 'unavailable',
      label: 'Unavailable',
      display: '—',
      badgeCls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      barCls: 'bg-slate-300 dark:bg-slate-600',
      dotCls: 'bg-slate-400',
    };
  }
  const num = Math.max(0, Math.min(100, Math.round(Number(percentage))));
  if (num >= 90) {
    return {
      tier: 'high',
      label: 'High',
      display: `${num}%`,
      badgeCls: 'bg-[#2A7D75]/10 text-[#1F625B] border-[#2A7D75]/30 dark:bg-[#2A7D75]/20 dark:text-teal-200 dark:border-[#2A7D75]/40',
      barCls: 'bg-[#2A7D75]',
      dotCls: 'bg-[#2A7D75]',
    };
  }
  if (num >= 70) {
    return {
      tier: 'medium',
      label: 'Medium',
      display: `${num}%`,
      badgeCls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-200 dark:border-amber-700/50',
      barCls: 'bg-amber-500',
      dotCls: 'bg-amber-500',
    };
  }
  return {
    tier: 'low',
    label: 'Low',
    display: `${num}%`,
    badgeCls: 'bg-[#E58A78]/15 text-[#9E3C2B] border-[#E58A78]/45 dark:bg-red-900/30 dark:text-red-200 dark:border-red-700/50',
    barCls: 'bg-[#E58A78]',
    dotCls: 'bg-[#E58A78]',
  };
}

export default function ConfidenceIndicator({
  label,
  percentage,
  type = 'ocr', // 'ocr' | 'match' | 'field'
  compact = false,
  showBar = false,
  subtitle = null,
}) {
  const meta = getConfidenceMeta(percentage);
  const typeTag =
    type === 'ocr'
      ? 'OCR'
      : type === 'match'
      ? 'Catalogue Match'
      : null;

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold tabular-nums whitespace-nowrap ${meta.badgeCls}`}
        title="Workflow triage band (High: 90-100%, Medium: 70-89%, Low: <70%). Not a clinical accuracy guarantee."
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotCls}`} aria-hidden="true" />
        {label && <span className="font-medium opacity-80">{label}:</span>}
        <span>{meta.label}</span>
        {meta.display !== '—' && <span className="font-mono">{meta.display}</span>}
      </span>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#0B192C] dark:text-slate-100 truncate">
              {label || 'Confidence'}
            </span>
            {typeTag && (
              <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {typeTag}
              </span>
            )}
          </div>
          {subtitle && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {subtitle}
            </p>
          )}
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold tabular-nums shrink-0 ${meta.badgeCls}`}
        >
          <span>{meta.label}</span>
          <span className="font-mono">{meta.display}</span>
        </span>
      </div>

      {showBar && (
        <div className="mt-2.5">
          <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${meta.barCls}`}
              style={{
                width:
                  meta.tier === 'unavailable'
                    ? '0%'
                    : `${Math.max(4, Math.min(100, Number(percentage) || 0))}%`,
              }}
            />
          </div>
          <div className="flex justify-between text-[10px] text-slate-400 mt-1 tabular-nums">
            <span>Low &lt;70%</span>
            <span>Medium 70–89%</span>
            <span>High 90–100%</span>
          </div>
        </div>
      )}
    </div>
  );
}
