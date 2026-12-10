// FILE PATH: src/components/ui/PageHeader.jsx
// AURA MED editorial PageHeader with sky-blue glass icon emblem and normalized icon tokens.

import {
  Activity,
  Building2,
  ClipboardList,
  FlaskConical,
  MessageSquareHeart,
  Pill,
  Receipt,
  Stethoscope,
  Users,
} from "lucide-react";

const ICON_TOKEN_MAP = {
  staff: <Users size={20} />,
  contact: <MessageSquareHeart size={20} />,
  lab: <FlaskConical size={20} />,
  pharmacy: <Pill size={20} />,
  billing: <Receipt size={20} />,
  doctors: <Stethoscope size={20} />,
  patients: <Users size={20} />,
  hospital: <Building2 size={20} />,
  activity: <Activity size={20} />,
  clipboard: <ClipboardList size={20} />,
};

export default function PageHeader({ title, subtitle, icon, actions, children }) {
  const resolvedIcon =
    typeof icon === "string" && ICON_TOKEN_MAP[icon.toLowerCase()]
      ? ICON_TOKEN_MAP[icon.toLowerCase()]
      : icon;

  return (
    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-7 pb-5 border-b border-slate-200/70 dark:border-slate-700/60">
      <div className="flex items-center gap-4 min-w-0">
        {resolvedIcon && (
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-xl text-white shadow-md shadow-primary-500/25 shrink-0">
            {resolvedIcon}
          </div>
        )}
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[28px] font-light text-slate-900 dark:text-white tracking-tight leading-tight">
            {title}
          </h1>
          {subtitle && (
            <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
              {subtitle}
            </p>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}
