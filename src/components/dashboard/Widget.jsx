// src/components/dashboard/Widget.jsx
// AURA MED frosted-glass dashboard widget shell.

export default function Widget({
  title,
  icon,
  children,
  actions,
  className = "",
}) {
  return (
    <section className={`frost-panel rounded-2xl ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3 border-b border-slate-200/50 dark:border-slate-700/50">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            {icon && <span className="text-base leading-none">{icon}</span>}
            <span>{title}</span>
          </h3>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
      )}
      <div className={title ? "p-5" : "p-5"}>{children}</div>
    </section>
  );
}
