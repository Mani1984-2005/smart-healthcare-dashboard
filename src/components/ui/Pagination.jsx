import { ChevronLeft, ChevronRight } from "lucide-react";

export default function Pagination({ page = 1, totalPages = 1, total = 0, onPageChange, disabled = false }) {
  const safeTotalPages = Math.max(1, Number(totalPages || 1));
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
      <span className="tabular-nums">
        Page {page} of {safeTotalPages} ({total} total)
      </span>
      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange?.(Math.max(1, page - 1))}
          aria-label="Previous page"
          className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40"
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          disabled={disabled || page >= safeTotalPages}
          onClick={() => onPageChange?.(Math.min(safeTotalPages, page + 1))}
          aria-label="Next page"
          className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40"
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
