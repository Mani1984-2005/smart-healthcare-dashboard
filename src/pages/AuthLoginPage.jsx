import { useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ClipboardCheck,
  Lock,
  Moon,
  Phone,
  ShieldCheck,
  Smartphone,
  Stethoscope,
  Sun,
  UserRound,
  AlertCircle,
} from "lucide-react";

const LOGIN_ROLES = [
  { name: "Admin", subtitle: "Full hospital command, clinical AI, OCR & operations", Icon: ShieldCheck },
  { name: "Doctor", subtitle: "Patients, Prescription OCR, Clinical AI & Laboratory", Icon: Stethoscope },
  { name: "Receptionist", subtitle: "Appointments, patients, doctors & billing desk", Icon: ClipboardCheck },
  { name: "Hospital", subtitle: "Enterprise clinical pavilion & departmental suite", Icon: Building2 },
  { name: "Patient", subtitle: "Appointments, specialists & patient relations portal", Icon: UserRound },
];

export default function AuthLoginPage({
  darkMode,
  setDarkMode,
  onLogin,
  onOidcLogin,
  onGoogleLogin,
  rememberMe = false,
  onToggleRememberMe,
  oidcConfigured = false,
  demoEnabled = false,
  authError = "",
  onBackToLanding,
}) {
  const [authTab, setAuthTab] = useState("sso"); // 'sso' | 'phone'
  const [phoneNumber, setPhoneNumber] = useState("");
  const [otpCode, setOtpCode] = useState("");

  return (
    <div className={darkMode ? "dark" : ""}>
      <div className="aura-canvas min-h-screen flex flex-col justify-center p-4 sm:p-6 lg:p-8 overflow-x-clip">
        <div className="aura-halo aura-halo-1" />
        <div className="aura-halo aura-halo-2" />
        <div className="aura-halo aura-halo-3" />

        <div className="relative z-10 w-full max-w-xl mx-auto mb-4 flex items-center justify-between">
          {onBackToLanding ? (
            <button
              type="button"
              onClick={onBackToLanding}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-white/80 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-primary-400 transition"
            >
              <ArrowLeft size={14} /> Back to Overview
            </button>
          ) : (
            <span />
          )}

          {setDarkMode && (
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
              className="p-2 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-white/80 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              {darkMode ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          )}
        </div>

        <div className="aura-studio-shell w-full max-w-xl mx-auto p-6 sm:p-9 animate-slide-up">
          {/* Branding */}
          <div className="flex items-center justify-center gap-3 mb-6">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-white shadow-lg shadow-primary-500/30">
              <Activity size={22} />
            </div>
            <div className="text-left">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white leading-tight">
                MediCare <span className="font-light text-primary-600 dark:text-primary-400">Pro</span>
              </h1>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">
                Secure Clinical Authentication
              </p>
            </div>
          </div>

          {/* Auth Method Tabs */}
          <div className="flex rounded-2xl bg-slate-200/70 dark:bg-slate-800/80 p-1 mb-6">
            <button
              type="button"
              onClick={() => setAuthTab("sso")}
              className={`flex-1 py-2 rounded-xl text-xs font-semibold transition ${
                authTab === "sso"
                  ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              OIDC &amp; Google Sign-In
            </button>
            <button
              type="button"
              onClick={() => setAuthTab("phone")}
              className={`flex-1 py-2 rounded-xl text-xs font-semibold transition inline-flex items-center justify-center gap-1.5 ${
                authTab === "phone"
                  ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              <Phone size={13} /> Phone OTP
            </button>
          </div>

          {authError && (
            <div
              role="alert"
              className="mb-4 text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 rounded-xl px-3.5 py-2.5 flex items-start gap-2"
            >
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          {authTab === "sso" ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => onOidcLogin?.({ rememberMe })}
                className="w-full px-4 py-3.5 rounded-2xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm flex items-center justify-between shadow-md transition"
              >
                <span className="flex items-center gap-2.5">
                  <ShieldCheck size={17} />
                  Sign in with Keycloak (OIDC PKCE)
                </span>
                <ArrowUpRight size={16} />
              </button>

              <button
                type="button"
                onClick={() => onGoogleLogin?.()}
                className="w-full px-4 py-3.5 rounded-2xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 font-semibold text-sm flex items-center justify-between shadow-sm transition"
              >
                <span className="flex items-center gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-gradient-to-br from-blue-500 via-emerald-500 to-amber-500 text-white text-[11px] font-bold flex items-center justify-center">
                    G
                  </span>
                  Continue with Google (via OIDC)
                </span>
                <ArrowUpRight size={16} />
              </button>

              {/* Remember Me & Session Security */}
              <label className="flex items-start gap-2.5 pt-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(rememberMe)}
                  onChange={(e) => onToggleRememberMe?.(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <span className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  <strong>Remember my session</strong> — enables short-lived in-memory token refresh rotation and 15-minute inactivity lock. Refresh tokens are never stored in browser storage.
                </span>
              </label>

              {!oidcConfigured && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl px-3.5 py-2.5">
                  Keycloak OIDC is not configured in this environment (set{" "}
                  <code className="font-mono">VITE_KEYCLOAK_URL</code>,{" "}
                  <code className="font-mono">VITE_KEYCLOAK_REALM</code>, and{" "}
                  <code className="font-mono">VITE_KEYCLOAK_CLIENT_ID</code>).
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
                <Lock size={15} className="shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Server-Side SMS &amp; OTP Verification Required</p>
                  <p className="mt-0.5 leading-relaxed">
                    Phone OTP authentication requires an SMS delivery provider and server-verified OTP exchange endpoint integrated with Keycloak/JWKS. Client-only OTP bypass is disabled for healthcare security.
                  </p>
                </div>
              </div>

              <div className="space-y-3 opacity-60">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Mobile Number
                  </label>
                  <div className="relative">
                    <Smartphone size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="tel"
                      disabled
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="+91 98765 43210"
                      className="aura-input w-full pl-9 pr-3 py-2.5 text-sm rounded-xl cursor-not-allowed"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    One-Time Password (OTP)
                  </label>
                  <input
                    type="text"
                    disabled
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="6-digit verification code"
                    className="aura-input w-full px-3 py-2.5 text-sm rounded-xl cursor-not-allowed"
                  />
                </div>
                <button
                  type="button"
                  disabled
                  className="w-full py-3 rounded-2xl bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 text-sm font-semibold cursor-not-allowed"
                >
                  Send OTP (Unavailable — Backend Provider Not Configured)
                </button>
              </div>
            </div>
          )}

          {demoEnabled && (
            <div className="mt-6 pt-5 border-t border-slate-200/70 dark:border-slate-700/70 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 text-center">
                Local UI Demo Preview (No Backend Token)
              </p>
              {LOGIN_ROLES.map(({ name, subtitle, Icon }) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => onLogin?.(name)}
                  className="selector-pill w-full px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-primary-50 dark:bg-primary-500/15 text-primary-600 dark:text-primary-300 flex items-center justify-center shrink-0 group-hover:bg-primary-500 group-hover:text-white transition-colors">
                      <Icon size={17} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">Demo: {name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{subtitle}</p>
                    </div>
                  </div>
                  <ArrowUpRight size={15} className="text-slate-400 group-hover:text-primary-500 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
