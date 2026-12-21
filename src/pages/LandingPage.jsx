import { useState } from "react";
import {
  Activity,
  ArrowRight,
  Calendar,
  CreditCard,
  FileText,
  FlaskConical,
  Lock,
  MapPin,
  Mic,
  Moon,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Sun,
  Users,
  CheckCircle2,
  Menu,
  X,
} from "lucide-react";

const IMPLEMENTED_FEATURES = [
  {
    icon: Users,
    title: "Patient Records & Profiles",
    desc: "Tenant-scoped patient registration, allergies, chronic conditions, medical timeline, and CSV/JSON export.",
    tag: "PostgreSQL",
  },
  {
    icon: Stethoscope,
    title: "Doctors & Appointments",
    desc: "Hospital specialist directory, availability checks, conflict-safe booking, rescheduling, and cancellation.",
    tag: "RBAC Protected",
  },
  {
    icon: ScanLine,
    title: "Prescription OCR Intake",
    desc: "Private prescription upload with PaddleOCR inference, Tesseract.js fallback, Ghostscript PDF rendering, and pharmacist review.",
    tag: "Clinician Review",
  },
  {
    icon: CreditCard,
    title: "Billing & Revenue Ledger",
    desc: "Itemized patient invoices, tax/discount calculation, payment status transitions, voiding, and PDF receipts.",
    tag: "Audit Logged",
  },
  {
    icon: FlaskConical,
    title: "Laboratory & Imaging",
    desc: "Patient-scoped lab reports, reference ranges, abnormal/critical safety flags, and X-ray imaging views.",
    tag: "Safety Flags",
  },
  {
    icon: Sparkles,
    title: "Clinical AI Decision Support",
    desc: "Drug interaction, allergy conflict, and duplicate therapy checks designed strictly as advisory support for clinicians.",
    tag: "Advisory Only",
  },
  {
    icon: Mic,
    title: "MediCare Voice Intelligence",
    desc: "Integrated clinical voice dictation and structured extraction workflow when local MVI service is enabled.",
    tag: "Multilingual",
  },
  {
    icon: MapPin,
    title: "Geo Healthcare Intelligence",
    desc: "Interactive 2D/3D healthcare facility mapping with straight-line radius filtering and cluster layers.",
    tag: "Leaflet + deck.gl",
  },
];

const SECURITY_CONTROLS = [
  {
    title: "Keycloak OIDC (PKCE S256)",
    desc: "Authorization Code flow with PKCE keeps access and refresh tokens in memory—never persisted in localStorage.",
  },
  {
    title: "Hospital Tenant Isolation",
    desc: "Backend guards verify authenticated hospital context and patient ownership on clinical, billing, and lab endpoints.",
  },
  {
    title: "Private Clinical Uploads",
    desc: "Prescriptions are validated by magic bytes, stored outside public web roots, and reviewed by qualified clinicians.",
  },
  {
    title: "Tamper-Aware Audit Trail",
    desc: "Clinical mutations, invoice status updates, OCR events, and RBAC changes record structured hospital-scoped audit logs.",
  },
];

const PREVIEW_TABS = [
  {
    id: "operations",
    label: "Executive Operations",
    badge: "Live API Sync",
    metrics: [
      { k: "Auth Model", v: "OIDC PKCE" },
      { k: "Data Store", v: "PostgreSQL" },
      { k: "Cache Guard", v: "Tenant-Keyed" },
    ],
    highlights: [
      "Real-time appointment queue with reschedule & cancel",
      "Billing summary and clinical safety analytics",
      "Explicit unavailable states where backend telemetry is absent",
    ],
  },
  {
    id: "ocr",
    label: "Prescription OCR",
    badge: "Pharmacist Review",
    metrics: [
      { k: "Primary OCR", v: "PaddleOCR" },
      { k: "Fallback", v: "Tesseract.js" },
      { k: "PDF Engine", v: "Ghostscript" },
    ],
    highlights: [
      "Magic-byte file verification for PNG, JPEG, WebP & PDF",
      "Multi-page truncation warnings and confidence indicators",
      "Mandatory pharmacist verification before dispensing",
    ],
  },
  {
    id: "billing",
    label: "Billing & Lab",
    badge: "Audit Logged",
    metrics: [
      { k: "Invoices", v: "Itemized" },
      { k: "Lab Scope", v: "Patient UUID" },
      { k: "Receipts", v: "PDF Export" },
    ],
    highlights: [
      "Server-paginated patient search across Billing & Laboratory",
      "Immutable financial ledger with controlled void/refund transitions",
      "Automated critical-value safety flags on lab reports",
    ],
  },
];

export default function LandingPage({ darkMode, setDarkMode, onNavigateLogin }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activePreview, setActivePreview] = useState("operations");
  const currentPreview = PREVIEW_TABS.find((t) => t.id === activePreview) || PREVIEW_TABS[0];

  return (
    <div className={darkMode ? "dark" : ""}>
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors overflow-x-clip">
        {/* Ambient Background Glows */}
        <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
          <div className="absolute -top-40 -left-32 w-[36rem] h-[36rem] rounded-full bg-primary-400/20 dark:bg-primary-500/15 blur-3xl" />
          <div className="absolute top-1/3 -right-32 w-[32rem] h-[32rem] rounded-full bg-cyan-400/15 dark:bg-cyan-500/10 blur-3xl" />
        </div>

        {/* Sticky Navigation */}
        <header className="sticky top-0 z-40 border-b border-slate-200/70 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/80 backdrop-blur-xl">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
            <a href="#top" className="flex items-center gap-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded-xl">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary-400 to-primary-600 flex items-center justify-center text-white shadow-md shadow-primary-500/25">
                <Activity size={18} />
              </div>
              <div>
                <span className="text-lg font-semibold tracking-tight">
                  MediCare <span className="font-light text-primary-600 dark:text-primary-400">Pro</span>
                </span>
              </div>
            </a>

            <nav aria-label="Landing navigation" className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
              <a href="#overview" className="hover:text-primary-600 dark:hover:text-primary-400 transition-colors">Product</a>
              <a href="#features" className="hover:text-primary-600 dark:hover:text-primary-400 transition-colors">Features</a>
              <a href="#security" className="hover:text-primary-600 dark:hover:text-primary-400 transition-colors">Security</a>
              <a href="#preview" className="hover:text-primary-600 dark:hover:text-primary-400 transition-colors">Preview</a>
              <a href="#contact" className="hover:text-primary-600 dark:hover:text-primary-400 transition-colors">Contact</a>
            </nav>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setDarkMode?.((d) => !d)}
                aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
                className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-primary-400 transition-colors"
              >
                {darkMode ? <Sun size={16} /> : <Moon size={16} />}
              </button>

              <button
                type="button"
                onClick={onNavigateLogin}
                className="hidden sm:inline-flex px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                Login
              </button>
              <button
                type="button"
                onClick={onNavigateLogin}
                className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold bg-primary-600 hover:bg-primary-700 text-white shadow-md shadow-primary-500/20 transition-all"
              >
                Get Started <ArrowRight size={15} />
              </button>

              <button
                type="button"
                onClick={() => setMobileMenuOpen((o) => !o)}
                aria-label="Toggle menu"
                className="md:hidden p-2 rounded-xl border border-slate-200 dark:border-slate-800"
              >
                {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div className="md:hidden border-t border-slate-200 dark:border-slate-800 px-4 py-4 space-y-3 bg-white dark:bg-slate-950">
              <div className="flex flex-col gap-2 text-sm font-medium">
                <a href="#overview" onClick={() => setMobileMenuOpen(false)} className="py-1.5">Product</a>
                <a href="#features" onClick={() => setMobileMenuOpen(false)} className="py-1.5">Features</a>
                <a href="#security" onClick={() => setMobileMenuOpen(false)} className="py-1.5">Security</a>
                <a href="#preview" onClick={() => setMobileMenuOpen(false)} className="py-1.5">Preview</a>
                <a href="#contact" onClick={() => setMobileMenuOpen(false)} className="py-1.5">Contact</a>
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold"
                >
                  Login
                </button>
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  className="flex-1 py-2.5 rounded-xl bg-primary-600 text-white text-sm font-semibold"
                >
                  Get Started
                </button>
              </div>
            </div>
          )}
        </header>

        {/* Cinematic 3D Hero Section */}
        <section id="overview" className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 pb-20 lg:pt-20 lg:pb-28">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-primary-50 dark:bg-primary-500/15 border border-primary-200/80 dark:border-primary-500/30 text-xs font-semibold text-primary-700 dark:text-primary-300">
                <ShieldCheck size={14} />
                Tenant-Isolated Clinical Operations Platform
              </div>

              <h1 className="text-4xl sm:text-5xl lg:text-[54px] font-semibold tracking-tight leading-[1.08] text-slate-900 dark:text-white">
                Precision clinical workflows,{" "}
                <span className="bg-gradient-to-r from-primary-500 to-cyan-500 bg-clip-text text-transparent">
                  built for modern hospitals.
                </span>
              </h1>

              <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                MediCare Pro unifies patient records, doctor scheduling, itemized billing, patient-scoped laboratory reports, and clinician-reviewed prescription OCR in one secure platform.
              </p>

              <div className="flex flex-wrap items-center gap-3.5 pt-2">
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm shadow-lg shadow-primary-500/25 transition-all"
                >
                  Access Clinical Workspace <ArrowRight size={16} />
                </button>
                <a
                  href="#features"
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 hover:border-primary-400 font-semibold text-sm transition-colors"
                >
                  Explore Capabilities
                </a>
              </div>
            </div>

            {/* 3D Perspective Hero Stage */}
            <div className="lg:col-span-6 perspective-stage">
              <div className="relative hero-3d-tilt">
                <div className="rounded-3xl border border-white/80 dark:border-slate-700/70 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl shadow-2xl p-6 space-y-5">
                  <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary-500 to-cyan-500 flex items-center justify-center text-white">
                        <Activity size={18} />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">Clinical Command Center</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">Keycloak OIDC · PostgreSQL</p>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30">
                      RBAC Enforced
                    </span>
                  </div>

                  {/* Animated ECG / Telemetry Visual */}
                  <div className="rounded-2xl bg-slate-950 text-white p-4 relative overflow-hidden">
                    <div className="flex items-center justify-between text-[11px] text-slate-400 mb-2">
                      <span>Clinical Safety &amp; OCR Pipeline</span>
                      <span className="font-mono text-cyan-400">ACTIVE</span>
                    </div>
                    <svg viewBox="0 0 360 64" className="w-full h-14" aria-hidden="true">
                      <polyline
                        fill="none"
                        stroke="url(#ecgGrad)"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points="0,34 60,34 78,24 90,42 104,12 118,52 132,34 190,34 208,22 220,40 234,14 248,50 262,34 360,34"
                      />
                      <defs>
                        <linearGradient id="ecgGrad" x1="0" y1="0" x2="1" y2="0">
                          <stop offset="0%" stopColor="#3b93ff" />
                          <stop offset="50%" stopColor="#22d3ee" />
                          <stop offset="100%" stopColor="#10b981" />
                        </linearGradient>
                      </defs>
                    </svg>
                  </div>

                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/60 dark:border-slate-700/60">
                      <Calendar size={16} className="mx-auto text-primary-500 mb-1" />
                      <p className="text-xs font-semibold">Scheduling</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Conflict-Safe</p>
                    </div>
                    <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/60 dark:border-slate-700/60">
                      <FileText size={16} className="mx-auto text-cyan-500 mb-1" />
                      <p className="text-xs font-semibold">OCR Review</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Human-Verified</p>
                    </div>
                    <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/60 dark:border-slate-700/60">
                      <Lock size={16} className="mx-auto text-emerald-500 mb-1" />
                      <p className="text-xs font-semibold">Isolation</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Hospital-Scoped</p>
                    </div>
                  </div>
                </div>

                {/* Floating Depth Badges */}
                <div className="hidden sm:flex float-slow absolute -top-5 -right-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl px-4 py-2.5 items-center gap-2.5">
                  <ShieldCheck size={16} className="text-emerald-500" />
                  <span className="text-xs font-semibold">OIDC PKCE + JWKS</span>
                </div>
                <div className="hidden sm:flex float-delayed absolute -bottom-5 -left-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl px-4 py-2.5 items-center gap-2.5">
                  <ScanLine size={16} className="text-primary-500" />
                  <span className="text-xs font-semibold">PaddleOCR + Tesseract</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Product Features */}
        <section id="features" className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 border-t border-slate-200/70 dark:border-slate-800/70">
          <div className="max-w-2xl mb-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-primary-600 dark:text-primary-400 mb-2">
              Implemented Modules
            </p>
            <h2 className="text-3xl font-semibold tracking-tight">
              Built around real clinical &amp; operational workflows
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
              Every module below maps directly to authenticated MediCare Pro backend services.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {IMPLEMENTED_FEATURES.map((feat) => {
              const Icon = feat.icon;
              return (
                <div
                  key={feat.title}
                  className="card-3d rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/80 p-5 flex flex-col justify-between shadow-sm"
                >
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <div className="w-10 h-10 rounded-xl bg-primary-50 dark:bg-primary-500/15 text-primary-600 dark:text-primary-400 flex items-center justify-center">
                        <Icon size={18} />
                      </div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {feat.tag}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold mb-1.5">{feat.title}</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{feat.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Security & Trust */}
        <section id="security" className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 border-t border-slate-200/70 dark:border-slate-800/70">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5">
              <p className="text-xs font-semibold uppercase tracking-widest text-emerald-600 dark:text-emerald-400 mb-2">
                Security Architecture
              </p>
              <h2 className="text-3xl font-semibold tracking-tight mb-3">
                Zero-trust boundaries for sensitive patient records
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                MediCare Pro enforces server-side authentication, role-based permissions, and hospital tenant guards across clinical APIs. All AI and OCR extractions remain advisory until verified by a qualified clinician.
              </p>
            </div>
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {SECURITY_CONTROLS.map((ctrl) => (
                <div
                  key={ctrl.title}
                  className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/80 p-5"
                >
                  <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 mb-2">
                    <ShieldCheck size={16} />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{ctrl.title}</h3>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{ctrl.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Interactive Product Preview */}
        <section id="preview" className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 border-t border-slate-200/70 dark:border-slate-800/70">
          <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 p-6 sm:p-10 shadow-xl">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight">Interactive Workspace Preview</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                  Inspect how MediCare Pro separates clinical modules and enforces verification gates.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {PREVIEW_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActivePreview(tab.id)}
                    className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
                      activePreview === tab.id
                        ? "bg-primary-600 text-white shadow"
                        : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-7 space-y-4">
                <span className="inline-block px-3 py-1 rounded-full text-xs font-semibold bg-primary-50 dark:bg-primary-500/15 text-primary-700 dark:text-primary-300">
                  {currentPreview.badge}
                </span>
                <h3 className="text-xl font-semibold">{currentPreview.label}</h3>
                <ul className="space-y-2.5">
                  {currentPreview.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2.5 text-sm text-slate-600 dark:text-slate-300">
                      <CheckCircle2 size={16} className="text-emerald-500 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-5 grid grid-cols-3 gap-3">
                {currentPreview.metrics.map((m) => (
                  <div
                    key={m.k}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 text-center"
                  >
                    <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">{m.k}</p>
                    <p className="text-sm font-semibold mt-1 text-slate-900 dark:text-white">{m.v}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Footer / Contact */}
        <footer id="contact" className="relative z-10 border-t border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-950/80 py-10">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            <div>
              <div className="flex items-center gap-2 font-semibold text-base">
                <Activity size={18} className="text-primary-600" />
                <span>MediCare Pro</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Smart Healthcare Operations &amp; Clinical Intelligence Platform
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-xs text-slate-600 dark:text-slate-400">
              <a href="#features" className="hover:text-primary-600">Capabilities</a>
              <a href="#security" className="hover:text-primary-600">Security Architecture</a>
              <button type="button" onClick={onNavigateLogin} className="font-semibold text-primary-600 dark:text-primary-400 hover:underline">
                Sign In
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
