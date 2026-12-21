import { Building2, KeyRound, LogOut, Settings, ShieldCheck, UserCircle } from "lucide-react";
import { PageHeader, StatusBadge, ActionButton } from "../components/ui";
import { useAuth } from "../context/AuthContext";

export default function ProfilePage({ setPage, onLogout }) {
  const { user, authMode, rememberMe } = useAuth();
  const roles = Array.isArray(user?.roles) && user.roles.length > 0 ? user.roles : [user?.role || "Unknown"];
  const tenantId = user?.hospital_id || user?.hospitalId || user?.tenantId || "Unbound / Default";

  return (
    <div className="max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Account & Clinical Profile"
        subtitle="Verified identity, role claims, and hospital tenant binding"
        icon={<UserCircle size={20} />}
        actions={
          <div className="flex items-center gap-2">
            {setPage && (
              <ActionButton
                icon={() => <Settings size={14} />}
                label="Settings"
                onClick={() => setPage("Settings")}
              />
            )}
            {onLogout && (
              <ActionButton
                icon={() => <LogOut size={14} />}
                label="Sign Out"
                onClick={onLogout}
              />
            )}
          </div>
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="frost-panel rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary-400 to-primary-600 text-white flex items-center justify-center text-lg font-bold">
              {(user?.name || "U").charAt(0).toUpperCase()}
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {user?.name || "Authenticated User"}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {user?.email || "No email claim"}
              </p>
            </div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/60 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500 dark:text-slate-400">Subject / UID</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">{user?.uid || user?.sub || "—"}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500 dark:text-slate-400">Auth Provider</span>
              <StatusBadge status={authMode === "oidc" ? "OIDC PKCE" : authMode || "Unknown"} />
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500 dark:text-slate-400">Remember Session</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {rememberMe ? "Enabled (In-Memory Refresh)" : "Disabled"}
              </span>
            </div>
          </div>
        </div>

        <div className="frost-panel rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-primary-600 dark:text-primary-400">
            <ShieldCheck size={18} />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Verified RBAC &amp; Tenant Binding
            </h2>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <p className="text-slate-500 dark:text-slate-400 mb-1 flex items-center gap-1.5">
                <KeyRound size={12} /> Assigned Roles
              </p>
              <div className="flex flex-wrap gap-1.5">
                {roles.map((r) => (
                  <span
                    key={r}
                    className="px-2.5 py-1 rounded-full bg-primary-50 dark:bg-primary-500/15 text-primary-700 dark:text-primary-300 font-semibold"
                  >
                    {r}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <p className="text-slate-500 dark:text-slate-400 mb-1 flex items-center gap-1.5">
                <Building2 size={12} /> Hospital Tenant ID
              </p>
              <p className="font-mono text-slate-800 dark:text-slate-200 break-all">{tenantId}</p>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
            Role permissions and hospital bindings are enforced server-side via JWT/JWKS validation and cannot be modified from the browser.
          </p>
        </div>
      </div>
    </div>
  );
}
