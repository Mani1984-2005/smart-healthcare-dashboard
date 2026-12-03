// FILE PATH: src/components/ui/Button.jsx
// Reusable Button primitive styled in the AURA MED sky-blue glass system.

import { Loader2 } from "lucide-react";

const VARIANT_CLASSES = {
  primary:
    "aura-btn-primary text-white disabled:opacity-50 disabled:shadow-none",
  secondary:
    "bg-white/85 dark:bg-slate-800/85 text-primary-700 dark:text-primary-300 border border-primary-200/80 dark:border-primary-500/30 hover:bg-primary-50 dark:hover:bg-primary-500/15 shadow-soft disabled:opacity-50",
  ghost:
    "bg-transparent text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/70 hover:text-primary-600 dark:hover:text-primary-300 disabled:opacity-45",
  danger:
    "aura-btn-emergency text-white disabled:opacity-50 disabled:shadow-none",
  outline:
    "bg-white/75 dark:bg-slate-900/60 text-slate-700 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 hover:border-primary-300 dark:hover:border-primary-500/50 disabled:opacity-45",
};

const SIZE_CLASSES = {
  sm: "h-9 px-3.5 text-xs gap-1.5 rounded-full",
  md: "h-10 px-4.5 text-sm gap-2 rounded-full",
  lg: "h-11 px-6 text-sm gap-2 rounded-full",
};

export default function Button({
  children,
  variant = "primary",
  size = "md",
  icon = null,
  iconPosition = "left",
  loading = false,
  disabled = false,
  fullWidth = false,
  type = "button",
  className = "",
  onClick,
  ...rest
}) {
  const isDisabled = disabled || loading;

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={isDisabled}
      className={`
        inline-flex items-center justify-center
        font-semibold tracking-tight whitespace-nowrap
        transition-all duration-200
        disabled:cursor-not-allowed
        focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 focus-visible:ring-offset-1
        ${VARIANT_CLASSES[variant] || VARIANT_CLASSES.primary}
        ${SIZE_CLASSES[size] || SIZE_CLASSES.md}
        ${fullWidth ? "w-full" : ""}
        ${className}
      `}
      {...rest}
    >
      {loading ? (
        <Loader2 size={15} className="animate-spin shrink-0" />
      ) : (
        icon && iconPosition === "left" && icon
      )}
      {children && <span className="inline-flex items-center gap-1.5">{children}</span>}
      {!loading && icon && iconPosition === "right" && icon}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  variant = "ghost",
  size = "md",
  className = "",
  onClick,
  disabled = false,
  ...rest
}) {
  const sizeMap = {
    sm: "w-8 h-8",
    md: "w-10 h-10",
    lg: "w-11 h-11",
  };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`
        inline-flex items-center justify-center
        rounded-full
        transition-all duration-200
        disabled:opacity-40 disabled:cursor-not-allowed
        focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400
        ${VARIANT_CLASSES[variant] || VARIANT_CLASSES.ghost}
        ${sizeMap[size] || sizeMap.md}
        ${className}
      `}
      {...rest}
    >
      {icon}
    </button>
  );
}
