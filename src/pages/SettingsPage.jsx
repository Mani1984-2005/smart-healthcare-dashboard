import { Info, Lock, Moon, Settings, ShieldCheck, Sun } from "lucide-react";
import { PageHeader, ActionButton } from "../components/ui";
import { useAuth } from "../context/AuthContext";

export default function SettingsPage({ darkMode, setDarkMode, onLogout }) {
  const { rememberMe, setRememberMe, authMode } = useAuth();

  return (
    <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Application Settings"
        subtitle="Manage display preferences, session persistence, and security controls"
        icon={<Settings size={20} />}
      />

      <div className="space-y-5">
        {/* Appearance */}
        <div className="frost-panel rounded-2xl p-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary-50 dark:bg-primary-500/15 text-primary-600 dark:text-primary-400 flex items-center justify-center">
              {darkMode ? <Moon size={18} /> : <Sun size={18} />}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Interface Theme</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Switch between high-contrast light and clinical dark themes.
              </p>
            </div>
          </div>
          <ActionButton
            icon={() => (darkMode ? <Sun size={14} /> : <Moon size={14} />)}
            label={darkMode ? "Switch to Light" : "Switch to Dark"}
            onClick={() => setDarkMode?.((d) => !d)}
          />
        </div>

        {/* Session & Security */}
        <div className="frost-panel rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck size={18} className="text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Session Persistence &amp; Inactivity Protection
            </h2>
          </div>

          <label className="flex items-start gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={Boolean(rememberMe)}
              onChange={(e) => setRememberMe?.(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
            />
            <span className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <strong>Remember my session</strong> — schedules proactive in-memory OIDC refresh rotation ({authMode === "oidc" ? "active" : "applies when signed in via Keycloak OIDC"}). Refresh tokens are never written to browser storage, and idle sessions lock automatically after 15 minutes.
            </span>
          </label>

          {onLogout && (
            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/60 flex items-center justify-between">
              <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Lock size={13} /> Clear TanStack Query cache &amp; end active session
              </span>
              <ActionButton label="Lock & Sign Out" onClick={onLogout} />
            </div>
          )}
        </div>

        {/* Unsupported Organization Settings Notice */}
        <div className="rounded-2xl border border-sky-200/80 dark:border-sky-500/30 bg-sky-50/70 dark:bg-sky-900/20 p-5 flex items-start gap-3 text-xs text-sky-900 dark:text-sky-200">
          <Info size={16} className="shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
          <div>
            <p className="font-semibold">Hospital Profile &amp; Notification Channels Unavailable</p>
            <p className="mt-1 leading-relaxed">
              Backend endpoints for persisting hospital organization metadata or SMS/WhatsApp notification preferences are not currently implemented. Simulated settings forms have been removed so only genuine client preferences are adjustable.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
