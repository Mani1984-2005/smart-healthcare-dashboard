import { Users, ShieldAlert, Clock, Calendar } from "lucide-react";
import { PageHeader, StatCard, EmptyState } from "../components/ui/index";

export default function StaffPage() {
  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Staff & Shift Operations"
        subtitle="Hospital workforce directory, shift rosters, and attendance management"
        icon={<Users size={20} />}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-7">
        <StatCard label="Workforce Directory" value="Unavailable" icon="users" color="primary" />
        <StatCard label="Attendance Tracking" value="Unavailable" icon="check" color="emerald" />
        <StatCard label="Shift Rosters" value="Unavailable" icon="clock" color="cyan" />
        <StatCard label="Payroll Status" value="Unavailable" icon="activity" color="amber" />
      </div>

      <div className="frost-panel rounded-2xl p-6 sm:p-10">
        <EmptyState
          icon={<ShieldAlert size={28} />}
          title="Workforce Management Not Supported by Backend"
          description="The current MediCare Pro backend does not provide workforce, shift-scheduling, attendance, or payroll APIs. Static demo staff records have been removed to prevent displaying unverified operational data."
        />
        <div className="mt-6 max-w-2xl mx-auto grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 dark:text-slate-300">
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/50 p-3.5 flex items-start gap-2.5">
            <Clock size={16} className="text-primary-500 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-slate-800 dark:text-slate-100">No Staff Endpoints</p>
              <p className="mt-0.5">
                RBAC role assignments are intentionally separated from HR workforce rosters and are not mapped here.
              </p>
            </div>
          </div>
          <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/50 p-3.5 flex items-start gap-2.5">
            <Calendar size={16} className="text-primary-500 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-slate-800 dark:text-slate-100">Clinical Directory Available</p>
              <p className="mt-0.5">
                Active hospital physicians can be viewed on the Doctors page via <code className="font-mono">/api/doctors</code>.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
