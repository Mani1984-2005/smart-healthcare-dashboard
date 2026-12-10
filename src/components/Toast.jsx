// src/components/Toast.jsx
// AURA MED frosted-glass toast notifications.
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export default function Toast({ toasts, removeToast }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-5 right-5 z-[60] flex flex-col gap-2.5 w-full max-w-sm px-3 pointer-events-none"
    >
      {toasts.map((toast) => {
        const isSuccess = toast.type === "success";
        const isError = toast.type === "error";
        const badgeStyle = isSuccess
          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
          : isError
          ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
          : "bg-primary-500/15 text-primary-600 dark:text-primary-300";

        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-white/90 dark:border-slate-700/80 shadow-lift p-3.5 animate-slide-up"
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${badgeStyle}`}
              >
                {isSuccess ? (
                  <CheckCircle2 size={16} />
                ) : isError ? (
                  <AlertCircle size={16} />
                ) : (
                  <Info size={16} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-sm text-slate-900 dark:text-white leading-tight">
                  {toast.title}
                </p>
                {toast.message && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-snug">
                    {toast.message}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => removeToast(toast.id)}
                className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
