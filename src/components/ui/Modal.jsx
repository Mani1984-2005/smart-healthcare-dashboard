// FILE PATH: src/components/ui/Modal.jsx
// AURA MED frosted-glass modal dialog primitive.

import { useEffect } from "react";
import { X } from "lucide-react";

const SIZE_CLASSES = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-2xl",
  xl: "max-w-3xl",
  full: "max-w-5xl",
};

export default function Modal({
  open,
  onClose,
  title,
  subtitle,
  size = "md",
  children,
  hideCloseButton = false,
  className = "",
}) {
  useEffect(() => {
    if (!open) return;
    function handleKey(e) {
      if (e.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      const original = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = original;
      };
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-md flex items-start justify-center p-4 overflow-y-auto animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`
          bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl
          border border-white/80 dark:border-slate-700/80
          rounded-3xl shadow-modal w-full my-8 overflow-hidden
          animate-slide-up
          ${SIZE_CLASSES[size] || SIZE_CLASSES.md}
          ${className}
        `}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || subtitle || !hideCloseButton) && (
          <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200/70 dark:border-slate-700/60">
            <div className="min-w-0">
              {title && (
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white tracking-tight">
                  {title}
                </h2>
              )}
              {subtitle && (
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {subtitle}
                </p>
              )}
            </div>
            {!hideCloseButton && (
              <button
                type="button"
                onClick={onClose}
                className="shrink-0 w-8 h-8 inline-flex items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                aria-label="Close"
              >
                <X size={17} />
              </button>
            )}
          </div>
        )}

        <div className="px-6 py-5 max-h-[72vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

function Footer({ children, className = "" }) {
  return (
    <div
      className={`flex items-center justify-end gap-3 px-6 py-4 -mx-6 -mb-5 mt-5 border-t border-slate-200/70 dark:border-slate-700/60 bg-slate-50/75 dark:bg-slate-950/50 ${className}`}
    >
      {children}
    </div>
  );
}

Modal.Footer = Footer;
