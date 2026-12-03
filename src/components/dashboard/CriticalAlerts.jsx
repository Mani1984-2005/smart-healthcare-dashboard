// src/components/dashboard/CriticalAlerts.jsx
// AURA MED frosted clinical alert feed.
import { AlertTriangle, Bell, CheckCircle2, Info, Siren } from "lucide-react";
import Widget from "./Widget";

export default function CriticalAlerts({ patients = [], appointments = [] }) {
  const emergencyPatients = patients.filter((p) => p.priority === "Emergency");
  const expiredTokens = appointments.filter((a) => {
    if (!a.date || a.status === "Completed" || a.status === "Confirmed") return false;
    try {
      return new Date(`${a.date}T${a.time || "00:00"}`) < new Date();
    } catch {
      return false;
    }
  });
  const highPriority = patients.filter((p) => p.priority === "High");

  const alerts = [
    ...emergencyPatients.map((p) => ({
      id: `emergency-${p.id}`,
      type: "emergency",
      title: "Emergency Patient",
      message: `${p.name} — ${p.disease || "Immediate attention required"}`,
    })),
    ...expiredTokens.slice(0, 3).map((a) => ({
      id: `expired-${a.id}`,
      type: "warning",
      title: "Missed Appointment",
      message: `${a.patient} with ${a.doctor} on ${a.date}`,
    })),
    {
      id: "bed-status",
      type: "info",
      title: "Bed Capacity",
      message: "General: 42/120 · ICU: 8/20",
    },
    ...(highPriority.length > 3
      ? [
          {
            id: "high-census",
            type: "warning",
            title: "High Priority Census",
            message: `${highPriority.length} patients flagged as High priority`,
          },
        ]
      : []),
  ];

  if (alerts.length === 0) {
    alerts.push({
      id: "all-clear",
      type: "success",
      title: "All Clear",
      message: "No critical alerts at this time.",
    });
  }

  const typeStyles = {
    emergency:
      "bg-rose-50/90 dark:bg-rose-500/10 border-rose-200/80 dark:border-rose-500/30 text-rose-900 dark:text-rose-200",
    warning:
      "bg-amber-50/90 dark:bg-amber-500/10 border-amber-200/80 dark:border-amber-500/30 text-amber-900 dark:text-amber-200",
    info: "bg-primary-50/85 dark:bg-primary-500/10 border-primary-200/80 dark:border-primary-500/30 text-primary-900 dark:text-primary-200",
    success:
      "bg-emerald-50/90 dark:bg-emerald-500/10 border-emerald-200/80 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200",
  };

  const iconMap = {
    emergency: <Siren size={15} className="text-rose-500" />,
    warning: <AlertTriangle size={15} className="text-amber-500" />,
    info: <Info size={15} className="text-primary-500" />,
    success: <CheckCircle2 size={15} className="text-emerald-500" />,
  };

  return (
    <Widget
      title="Critical Alerts"
      icon={<Bell size={16} className="text-primary-500" />}
      actions={
        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
          {alerts.length} alert{alerts.length !== 1 ? "s" : ""}
        </span>
      }
    >
      <div className="space-y-2.5">
        {alerts.slice(0, 5).map((alert) => (
          <div
            key={alert.id}
            className={`flex items-start gap-3 p-3 rounded-xl border ${
              typeStyles[alert.type] || typeStyles.info
            }`}
          >
            <span className="shrink-0 mt-0.5">{iconMap[alert.type] || iconMap.info}</span>
            <div className="min-w-0">
              <p className="text-xs font-semibold">{alert.title}</p>
              <p className="text-[11px] opacity-85 mt-0.5 leading-snug">{alert.message}</p>
            </div>
          </div>
        ))}
      </div>
    </Widget>
  );
}
