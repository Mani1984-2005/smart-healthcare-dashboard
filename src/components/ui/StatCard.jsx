// FILE PATH: src/components/ui/StatCard.jsx
// AURA MED frosted-glass KPI/Stat card with tabular figures and normalized icon keys.

import { useState, useEffect } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Hourglass,
  MessageSquare,
  RefreshCw,
  TrendingUp,
  Users,
  XCircle,
} from "lucide-react";

const ICON_MAP = {
  users: <Users size={18} />,
  check: <CheckCircle2 size={18} />,
  x: <XCircle size={18} />,
  clock: <Clock size={18} />,
  hourglass: <Hourglass size={18} />,
  sync: <RefreshCw size={18} />,
  alert: <AlertTriangle size={18} />,
  warning: <AlertTriangle size={18} />,
  feedback: <MessageSquare size={18} />,
  trend: <TrendingUp size={18} />,
  activity: <Activity size={18} />,
};

export default function StatCard({
  label,
  title,
  value,
  sub,
  subtitle,
  icon,
  trend,
  color = "primary",
  onClick,
}) {
  const displayLabel = label || title;
  const displaySub = sub || subtitle;
  const [animVal, setAnimVal] = useState(0);
  const numVal =
    typeof value === "number"
      ? value
      : parseFloat(String(value).replace(/[^0-9.-]/g, "")) || 0;

  useEffect(() => {
    let frame;
    const duration = 550;
    const start = performance.now();
    const animate = (now) => {
      const pct = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - pct, 3);
      setAnimVal(Math.round(numVal * eased));
      if (pct < 1) frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [numVal]);

  const colorMap = {
    primary: {
      bar: "from-primary-400 to-primary-600",
      bg: "bg-primary-50 dark:bg-primary-500/15",
      text: "text-primary-600 dark:text-primary-300",
      ring: "ring-primary-500/15",
    },
    indigo: {
      bar: "from-primary-400 to-primary-600",
      bg: "bg-primary-50 dark:bg-primary-500/15",
      text: "text-primary-600 dark:text-primary-300",
      ring: "ring-primary-500/15",
    },
    emerald: {
      bar: "from-emerald-400 to-emerald-600",
      bg: "bg-emerald-50 dark:bg-emerald-500/15",
      text: "text-emerald-600 dark:text-emerald-300",
      ring: "ring-emerald-500/15",
    },
    amber: {
      bar: "from-amber-400 to-amber-500",
      bg: "bg-amber-50 dark:bg-amber-500/15",
      text: "text-amber-600 dark:text-amber-300",
      ring: "ring-amber-500/15",
    },
    yellow: {
      bar: "from-amber-400 to-amber-500",
      bg: "bg-amber-50 dark:bg-amber-500/15",
      text: "text-amber-600 dark:text-amber-300",
      ring: "ring-amber-500/15",
    },
    rose: {
      bar: "from-rose-400 to-rose-600",
      bg: "bg-rose-50 dark:bg-rose-500/15",
      text: "text-rose-600 dark:text-rose-300",
      ring: "ring-rose-500/15",
    },
    cyan: {
      bar: "from-sky-400 to-primary-500",
      bg: "bg-sky-50 dark:bg-sky-500/15",
      text: "text-sky-600 dark:text-sky-300",
      ring: "ring-sky-500/15",
    },
    violet: {
      bar: "from-primary-400 to-blue-600",
      bg: "bg-blue-50 dark:bg-blue-500/15",
      text: "text-blue-600 dark:text-blue-300",
      ring: "ring-blue-500/15",
    },
    slate: {
      bar: "from-slate-400 to-slate-500",
      bg: "bg-slate-100 dark:bg-slate-700/50",
      text: "text-slate-600 dark:text-slate-300",
      ring: "ring-slate-500/15",
    },
    blue: {
      bar: "from-primary-400 to-primary-600",
      bg: "bg-primary-50 dark:bg-primary-500/15",
      text: "text-primary-600 dark:text-primary-300",
      ring: "ring-primary-500/15",
    },
  };
  const c = colorMap[color] || colorMap.primary;

  const formatted =
    typeof value === "number"
      ? animVal.toLocaleString("en-IN")
      : String(value ?? "—").replace(/[0-9,.]+/, (m) => {
          const n = Number(m.replace(/,/g, ""));
          return n
            ? Math.round(n * (numVal ? animVal / numVal : 1)).toLocaleString("en-IN")
            : m;
        });

  const resolvedIcon =
    typeof icon === "string" && ICON_MAP[icon.toLowerCase()]
      ? ICON_MAP[icon.toLowerCase()]
      : icon || <BarChart3 size={18} />;

  const Tag = onClick ? "button" : "div";

  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`group relative overflow-hidden frost-panel frost-panel-interactive rounded-2xl p-5 text-left w-full ${
        onClick ? "cursor-pointer" : ""
      }`}
    >
      <div className="flex items-start justify-between mb-3.5">
        <div
          className={`w-10 h-10 rounded-xl ${c.bg} ${c.text} flex items-center justify-center text-base ring-1 ${c.ring}`}
        >
          {resolvedIcon}
        </div>
        {typeof trend === "number" && trend !== 0 && (
          <span
            className={`inline-flex items-center gap-0.5 text-[11px] font-semibold px-2 py-0.5 rounded-full tabular-nums ${
              trend > 0
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
            }`}
          >
            <span>{trend > 0 ? "↑" : "↓"}</span>
            {Math.abs(trend)}%
          </span>
        )}
      </div>
      <p className="text-2xl font-semibold text-slate-900 dark:text-white tabular-nums tracking-tight">
        {formatted}
      </p>
      <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1">
        {displayLabel}
      </p>
      {displaySub && (
        <p className="text-[11px] text-slate-400 dark:text-slate-400 mt-0.5">
          {displaySub}
        </p>
      )}
      <div
        className={`absolute inset-x-0 bottom-0 h-0.5 bg-gradient-to-r ${c.bar} scale-x-0 group-hover:scale-x-100 transition-transform duration-300 origin-left`}
      />
    </Tag>
  );
}
