// FILE PATH: src/components/ui/DataTable.jsx
// High-density frosted-glass DataTable with tabular figures and responsive horizontal scroll.

import { ClipboardList } from "lucide-react";
import StatusBadge from "./StatusBadge";

export default function DataTable({
  columns,
  data,
  onRowClick,
  actions,
  emptyMessage = "No data available",
  isLoading,
}) {
  if (isLoading) {
    return (
      <div className="frost-panel rounded-2xl overflow-hidden">
        <div className="p-6 space-y-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex gap-4 animate-pulse">
              {columns.map((col, ci) => (
                <div
                  key={ci}
                  className="h-4 bg-slate-200/70 dark:bg-slate-700/60 rounded-md"
                  style={{ width: col.width || 110 }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!data || data.length === 0) {
    return (
      <div className="frost-panel rounded-2xl p-12 text-center">
        <div className="w-12 h-12 rounded-2xl bg-primary-50 dark:bg-primary-500/15 text-primary-500 flex items-center justify-center mx-auto mb-3">
          <ClipboardList size={22} />
        </div>
        <p className="text-slate-600 dark:text-slate-300 text-sm font-medium">
          {emptyMessage}
        </p>
      </div>
    );
  }

  return (
    <div className="frost-panel rounded-2xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200/70 dark:border-slate-700/60 bg-white/55 dark:bg-slate-900/45">
              {columns.map((col) => (
                <th
                  key={col.key}
                  className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap"
                >
                  {col.label}
                </th>
              ))}
              {actions && (
                <th className="px-4 py-3 text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/50 dark:divide-slate-700/50">
            {data.map((row, i) => (
              <tr
                key={row.id || i}
                onClick={() => onRowClick?.(row)}
                className={`group transition-colors ${
                  onRowClick ? "cursor-pointer" : ""
                } ${
                  i % 2 === 0
                    ? "bg-white/40 dark:bg-transparent"
                    : "bg-slate-50/40 dark:bg-slate-800/20"
                } hover:bg-primary-50/55 dark:hover:bg-primary-500/10`}
              >
                {columns.map((col) => {
                  const val = col.render ? col.render(row) : row[col.key];
                  return (
                    <td
                      key={col.key}
                      className="px-4 py-3 text-slate-700 dark:text-slate-200 tabular-nums align-middle"
                    >
                      {col.badge ? <StatusBadge status={val} /> : val}
                    </td>
                  );
                })}
                {actions && (
                  <td className="px-4 py-3 text-right align-middle">
                    <div className="flex items-center justify-end gap-1.5 sm:opacity-85 sm:group-hover:opacity-100 transition-opacity">
                      {actions(row)}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
