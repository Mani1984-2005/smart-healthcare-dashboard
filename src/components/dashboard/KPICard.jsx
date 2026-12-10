// src/components/dashboard/KPICard.jsx
// AURA MED frosted-glass KPI Card with tabular figures and sky-blue clinical palette.

export default function KPICard({
  label,
  value,
  icon,
  trend,
  trendLabel,
  color = "primary",
  sub,
  format,
}) {
  const accentMap = {
    primary: { bar: "from-primary-400 to-primary-600", chip: "bg-primary-50 text-primary-600 dark:bg-primary-500/15 dark:text-primary-300" },
    indigo: { bar: "from-primary-400 to-primary-600", chip: "bg-primary-50 text-primary-600 dark:bg-primary-500/15 dark:text-primary-300" },
    emerald: { bar: "from-emerald-400 to-emerald-600", chip: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300" },
    amber: { bar: "from-amber-400 to-amber-500", chip: "bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300" },
    cyan: { bar: "from-sky-400 to-primary-500", chip: "bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300" },
    rose: { bar: "from-rose-400 to-rose-600", chip: "bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300" },
    violet: { bar: "from-primary-400 to-blue-600", chip: "bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300" },
    blue: { bar: "from-primary-400 to-primary-600", chip: "bg-primary-50 text-primary-600 dark:bg-primary-500/15 dark:text-primary-300" },
    slate: { bar: "from-slate-400 to-slate-500", chip: "bg-slate-100 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300" },
  };

  const tone = accentMap[color] || accentMap.primary;
  const displayed = format ? format(value) : (value ?? "\u2014");

  return (
    <div className="group relative overflow-hidden frost-panel frost-panel-interactive rounded-2xl p-5">
      <div className="flex items-start justify-between mb-3">
        <span
          className={`w-10 h-10 rounded-xl flex items-center justify-center text-base font-semibold ${tone.chip}`}
        >
          {icon}
        </span>
        {typeof trend === "number" && trend !== 0 && (
          <span
            className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
              trend >= 0
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
            }`}
          >
            <svg
              className={`w-2.5 h-2.5 ${trend >= 0 ? "" : "rotate-180"}`}
              viewBox="0 0 12 12"
              fill="currentColor"
            >
              <path d="M6 2l4 6H2z" />
            </svg>
            {Math.abs(trend)}%
          </span>
        )}
      </div>
      <p className="text-2xl font-semibold text-slate-900 dark:text-white tracking-tight tabular-nums">
        {displayed}
      </p>
      <p className="text-xs text-slate-600 dark:text-slate-300 font-medium mt-1">
        {label}
      </p>
      {sub && (
        <p className="text-[11px] text-slate-400 dark:text-slate-400 mt-0.5 truncate">
          {sub}
        </p>
      )}
      {trendLabel && (
        <p className="text-[11px] text-slate-400 dark:text-slate-400 mt-0.5">
          {trendLabel}
        </p>
      )}
      <div
        className={`absolute inset-x-0 bottom-0 h-0.5 bg-gradient-to-r ${tone.bar} opacity-0 group-hover:opacity-100 transition-opacity duration-300`}
      />
    </div>
  );
}
