// FILE PATH: src/components/ui/Card.jsx
// Reusable frosted-glass Card container in the AURA MED design language.

const PADDING_CLASSES = {
  none: "",
  sm: "p-4",
  md: "p-5",
  lg: "p-6",
};

export default function Card({
  children,
  title,
  subtitle,
  action,
  padding = "md",
  hoverable = false,
  className = "",
  ...rest
}) {
  const hasHeader = title || subtitle || action;

  return (
    <div
      className={`
        frost-panel rounded-2xl
        ${hoverable ? "frost-panel-interactive" : ""}
        ${className}
      `}
      {...rest}
    >
      {hasHeader && (
        <div
          className={`flex items-start justify-between gap-4 px-5 pt-5 ${
            !children ? "pb-5" : "pb-4"
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h2 className="text-h3 text-slate-900 dark:text-slate-100">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="text-small text-slate-500 dark:text-slate-400 mt-0.5">
                {subtitle}
              </p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children && (
        <div
          className={
            hasHeader
              ? `${PADDING_CLASSES[padding]} ${padding !== "none" ? "pt-0" : ""}`
              : PADDING_CLASSES[padding]
          }
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function CardDivider({ className = "" }) {
  return <div className={`h-px bg-slate-200/70 dark:bg-slate-700/60 my-4 ${className}`} />;
}
