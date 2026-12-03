// FILE PATH: src/components/ui/StatusBadge.jsx
// Crisp clinical status badges with light and dark mode contrast.

const variants = {
  Active:
    "bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  Admitted:
    "bg-primary-50 text-primary-700 border-primary-200/80 dark:bg-primary-500/15 dark:text-primary-300 dark:border-primary-500/30",
  Discharged:
    "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-slate-700/50 dark:text-slate-300 dark:border-slate-600/50",
  Pending:
    "bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  Confirmed:
    "bg-sky-50 text-sky-700 border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30",
  Completed:
    "bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  Cancelled:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  Paid:
    "bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  Unpaid:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  Partial:
    "bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  Overdue:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  "In Progress":
    "bg-primary-50 text-primary-700 border-primary-200/80 dark:bg-primary-500/15 dark:text-primary-300 dark:border-primary-500/30",
  Available:
    "bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  Unavailable:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  Present:
    "bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  Absent:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  "Low Stock":
    "bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  "Out of Stock":
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  Expired:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
  "Expiring Soon":
    "bg-orange-50 text-orange-700 border-orange-200/80 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30",
  Routine:
    "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-slate-700/50 dark:text-slate-300 dark:border-slate-600/50",
  Urgent:
    "bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  Emergency:
    "bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
};

const dotColors = {
  Active: "bg-emerald-500",
  Available: "bg-emerald-500",
  Completed: "bg-emerald-500",
  Paid: "bg-emerald-500",
  Present: "bg-emerald-500",
  Confirmed: "bg-sky-500",
  Admitted: "bg-primary-500",
  "In Progress": "bg-primary-500",
  Pending: "bg-amber-500",
  Partial: "bg-amber-500",
  Urgent: "bg-amber-500",
  "Low Stock": "bg-amber-500",
  "Expiring Soon": "bg-orange-500",
  Unavailable: "bg-rose-500",
  Cancelled: "bg-rose-500",
  Unpaid: "bg-rose-500",
  Overdue: "bg-rose-500",
  Absent: "bg-rose-500",
  Emergency: "bg-rose-500",
  Expired: "bg-rose-500",
  "Out of Stock": "bg-rose-500",
};

export default function StatusBadge({ status, size = "sm" }) {
  const cls =
    variants[status] ||
    "bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";
  const dot = dotColors[status] || "bg-slate-400";
  const sizeCls =
    size === "lg" ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-semibold whitespace-nowrap ${cls} ${sizeCls}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} />
      {status}
    </span>
  );
}
