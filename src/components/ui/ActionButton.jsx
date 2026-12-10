// FILE PATH: src/components/ui/ActionButton.jsx
// Unified AURA MED ActionButton primitive preserving full backward compatibility.

export default function ActionButton({
  icon: Icon,
  label,
  onClick,
  primary,
  variant = "default",
  size = "md",
  disabled = false,
  className = "",
}) {
  const base =
    "inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap transition-all duration-200 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400";

  const sizeMap = {
    sm: "px-3.5 py-1.5 text-xs rounded-full",
    md: "px-4 py-2.5 text-sm rounded-full",
    lg: "px-6 py-3 text-sm rounded-full",
  };

  const variantMap = {
    default:
      "pill-white border border-white/90 dark:bg-slate-800/90 dark:text-slate-100 dark:border-slate-700/80 hover:border-primary-200",
    primary:
      "aura-btn-primary text-white",
    danger:
      "aura-btn-emergency text-white",
    ghost:
      "bg-white/55 dark:bg-slate-800/55 text-slate-700 dark:text-slate-200 border border-white/80 dark:border-slate-700/60 hover:bg-white/90 dark:hover:bg-slate-800 hover:text-primary-700 dark:hover:text-primary-300",
    success:
      "bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-soft hover:brightness-105",
  };

  const renderedIcon =
    typeof Icon === "function" ? Icon({ className: "w-4 h-4 shrink-0" }) : null;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${sizeMap[size] || sizeMap.md} ${
        variantMap[primary ? "primary" : variant] || variantMap.default
      } ${className}`}
    >
      {renderedIcon ? <span className="inline-flex items-center">{renderedIcon}</span> : null}
      <span>{label}</span>
    </button>
  );
}
