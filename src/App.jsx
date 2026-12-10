import { useState, useEffect, lazy, Suspense } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Building2,
  ClipboardCheck,
  ShieldCheck,
  Stethoscope,
  UserRound,
} from "lucide-react";
import Navbar from "./components/Navbar";
import Toast from "./components/Toast";
import ErrorBoundary from "./components/common/ErrorBoundary";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

const HomePage = lazy(() => import("./pages/HomePage"));
const PatientsPage = lazy(() => import("./pages/PatientsPage"));
const LaboratoryPage = lazy(() => import("./pages/LaboratoryPage"));
const DoctorsPage = lazy(() => import("./pages/DoctorsPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const StaffPage = lazy(() => import("./pages/StaffPage"));
const BillingPage = lazy(() => import("./pages/BillingPage"));
const PharmacyPage = lazy(() => import("./pages/PharmacyPage"));
const PatientRelationsPage = lazy(() => import("./pages/PatientRelationsPage"));
const PrescriptionOcrPage = lazy(() => import("./pages/PrescriptionOcrPage"));
const ClinicalAssistantPage = lazy(() => import("./pages/ClinicalAssistantPage"));
const AiClinicalAssistantPage = lazy(() => import("./pages/AiClinicalAssistantPage"));
const GeoIntelligencePage = lazy(() => import("./pages/GeoIntelligencePage"));

import { useToast } from "./hooks/usetoast.jsx";
import { useAuth } from "./context/AuthContext";
import { signInWithPopup } from "firebase/auth";
import { auth, googleProvider } from "./firebase";

const LOGIN_ROLES = [
  {
    name: "Admin",
    subtitle: "Full hospital command, clinical AI, OCR & operations",
    Icon: ShieldCheck,
  },
  {
    name: "Doctor",
    subtitle: "Patients, Prescription OCR, Clinical AI & Laboratory",
    Icon: Stethoscope,
  },
  {
    name: "Receptionist",
    subtitle: "Appointments, patients, doctors & billing desk",
    Icon: ClipboardCheck,
  },
  {
    name: "Hospital",
    subtitle: "Enterprise clinical pavilion & departmental suite",
    Icon: Building2,
  },
  {
    name: "Patient",
    subtitle: "Appointments, specialists & patient relations portal",
    Icon: UserRound,
  },
];

function LoginScreen({ darkMode, onLogin }) {
  return (
    <div className={darkMode ? "dark" : ""}>
      <div className="aura-canvas min-h-screen flex items-center justify-center p-4 sm:p-6 lg:p-8 overflow-hidden">
        <div className="aura-halo aura-halo-1" />
        <div className="aura-halo aura-halo-2" />
        <div className="aura-halo aura-halo-3" />

        <div className="aura-studio-shell w-full max-w-xl p-6 sm:p-10 animate-slide-up">
          <div className="flex items-center justify-center gap-3 mb-6">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center shadow-lg shadow-primary-500/30">
              <svg
                className="w-6 h-6 text-white"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
              </svg>
            </div>
            <div className="text-left">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white leading-tight">
                MediCare <span className="font-light text-primary-600 dark:text-primary-400">Pro</span>
              </h1>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">
                Precision Healthcare Studio
              </p>
            </div>
          </div>

          <div className="text-center mb-6">
            <h2 className="text-2xl sm:text-3xl font-light tracking-tight text-slate-900 dark:text-white">
              Select your clinical workspace
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Choose a role to sign in with Google or enter a role-scoped preview session.
            </p>
          </div>

          <div className="space-y-2.5">
            {LOGIN_ROLES.map(({ name, subtitle, Icon }) => (
              <button
                key={name}
                type="button"
                onClick={() => onLogin(name)}
                className="selector-pill w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left group"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-primary-50 dark:bg-primary-500/15 text-primary-600 dark:text-primary-300 flex items-center justify-center shrink-0 group-hover:bg-primary-500 group-hover:text-white transition-colors">
                    <Icon size={18} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Continue as {name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {subtitle}
                    </p>
                  </div>
                </div>
                <span className="w-8 h-8 rounded-full bg-white/80 dark:bg-slate-800 flex items-center justify-center text-slate-500 group-hover:bg-primary-500 group-hover:text-white transition-all shrink-0">
                  <ArrowUpRight size={15} />
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function AppLayout() {
  const { user, logout, loginAsGuest, loading } = useAuth();
  const { toasts, addToast, removeToast } = useToast();

  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem("theme") === "dark"
  );

  const [userRole, setUserRole] = useState(
    () => localStorage.getItem("role") || "Admin"
  );

  const [appointments, setAppointments] = useState([]);
  const [selectedDoctorFromPage, setSelectedDoctorFromPage] = useState(null);

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    localStorage.setItem("theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem("role", userRole);
  }, [userRole]);

  // Login handler with graceful fallback for preview iframe
  const handleLogin = async (role) => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      localStorage.setItem("role", role);
      setUserRole(role);
      addToast(
        "Login successful",
        `Welcome ${result.user?.displayName || role}`,
        "success"
      );
    } catch (err) {
      console.warn(
        "Google popup sign-in blocked or unavailable in iframe, using role session:",
        err
      );
      loginAsGuest(role);
      localStorage.setItem("role", role);
      setUserRole(role);
      addToast("Logged in as " + role, "Welcome to MediCare Pro", "success");
    }
  };

  const handleLogout = async () => {
    await logout();
    addToast("Logged out", "You have been signed out.", "info");
  };

  const formatCurrentPage = (path) => {
    if (path === "/" || path === "") return "Home";
    const cleaned = path.replace(/^\//, "").split("?")[0];
    if (cleaned === "prescription-ocr") {
      return "Prescription OCR";
    }
    if (cleaned === "clinical-ai") {
      return "AI Clinical Assistant";
    }
    if (cleaned === "clinical-assistant") {
      return "Clinical AI";
    }
    if (cleaned === "geo-intelligence") {
      return "Geo Intelligence";
    }
    if (
      cleaned === "patient-relations" ||
      cleaned === "reports" ||
      cleaned === "complaints" ||
      cleaned === "contact"
    ) {
      return "Patient Relations";
    }
    if (
      cleaned === "pharmacy" ||
      cleaned === "medicines" ||
      cleaned === "inventory" ||
      cleaned === "pharmacy-inventory" ||
      cleaned === "dispensing" ||
      cleaned === "prescriptions"
    ) {
      return "Pharmacy";
    }
    if (cleaned === "laboratory" || cleaned === "x-ray" || cleaned === "xray") {
      return "Laboratory";
    }
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  };
  const page = formatCurrentPage(location.pathname);

  const handleNavigatePage = (p) => {
    if (p === "Home") navigate("/");
    else if (p === "Patient Relations") navigate("/patient-relations");
    else if (p === "Prescription OCR") navigate("/prescription-ocr");
    else if (p === "Clinical AI") navigate("/clinical-assistant");
    else if (p === "AI Clinical Assistant") navigate("/clinical-ai");
    else if (p === "Geo Intelligence") navigate("/geo-intelligence");
    else navigate(`/${p.toLowerCase().replace(/\s+/g, "-")}`);
  };

  useEffect(() => {
    const onNavigateEvent = (event) => {
      const target = event?.detail;
      if (typeof target === "string" && target.trim()) {
        handleNavigatePage(target.trim());
      }
    };
    window.addEventListener("navigate", onNavigateEvent);
    return () => window.removeEventListener("navigate", onNavigateEvent);
  }, [navigate]);

  const pageProps = {
    darkMode,
    userRole,
    appointments,
    setAppointments,
    addToast,
    setPage: handleNavigatePage,
    setSelectedDoctorFromPage,
    preselectedDoctor: selectedDoctorFromPage,
    clearPreselectedDoctor: () => setSelectedDoctorFromPage(null),
  };

  if (loading) {
    return (
      <div className={darkMode ? "dark" : ""}>
        <div className="aura-canvas min-h-screen flex items-center justify-center p-6">
          <div className="aura-studio-shell px-8 py-6 text-center">
            <div className="w-8 h-8 rounded-full border-2 border-primary-500 border-t-transparent animate-spin mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Loading MediCare Pro...
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen darkMode={darkMode} onLogin={handleLogin} />;
  }

  return (
    <div className={darkMode ? "dark" : ""}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-full focus:bg-primary-600 focus:text-white focus:text-sm focus:font-semibold focus:shadow-lg"
      >
        Skip to main content
      </a>

      <div className="aura-canvas min-h-screen p-2 sm:p-3.5 lg:p-5">
        <div className="aura-halo aura-halo-1" />
        <div className="aura-halo aura-halo-2" />
        <div className="aura-halo aura-halo-3" />

        <div className="aura-studio-shell max-w-[1440px] mx-auto min-h-[calc(100vh-16px)] sm:min-h-[calc(100vh-28px)] lg:min-h-[calc(100vh-40px)] flex flex-col overflow-x-clip">
          <Navbar
            page={page}
            setPage={handleNavigatePage}
            darkMode={darkMode}
            setDarkMode={setDarkMode}
            user={{
              name: user?.name || user?.email || "Mani",
              role: userRole,
            }}
            onLogout={handleLogout}
          />

          <Toast toasts={toasts} removeToast={removeToast} />

          <main id="main-content" tabIndex={-1} className="flex-1 flex flex-col outline-none">
            <ErrorBoundary>
              <Suspense
                fallback={
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex-1 flex flex-col items-center justify-center py-20 text-slate-500 dark:text-slate-400"
                  >
                    <div className="w-7 h-7 rounded-full border-2 border-primary-500 border-t-transparent animate-spin mb-3" />
                    <span className="text-sm font-medium">Loading clinical module...</span>
                  </div>
                }
              >
                <Routes>
                  <Route path="/" element={<HomePage {...pageProps} />} />
                  <Route path="/dashboard" element={<DashboardPage {...pageProps} />} />
                  <Route path="/patients" element={<PatientsPage darkMode={darkMode} />} />
                  <Route path="/doctors" element={<DoctorsPage {...pageProps} />} />

                  {/* Unified Pharmacy Module with backward-compatible deep links */}
                  <Route path="/pharmacy" element={<PharmacyPage darkMode={darkMode} />} />
                  <Route path="/medicines" element={<PharmacyPage darkMode={darkMode} initialTab="medicines" />} />
                  <Route path="/inventory" element={<PharmacyPage darkMode={darkMode} initialTab="inventory" />} />
                  <Route path="/pharmacy-inventory" element={<PharmacyPage darkMode={darkMode} initialTab="inventory" />} />
                  <Route path="/dispensing" element={<PharmacyPage darkMode={darkMode} initialTab="dispensing" />} />
                  <Route path="/prescriptions" element={<PharmacyPage darkMode={darkMode} initialTab="dispensing" />} />

                  {/* Unified Laboratory Module with X-Ray integration */}
                  <Route path="/laboratory" element={<LaboratoryPage darkMode={darkMode} />} />
                  <Route path="/x-ray" element={<LaboratoryPage darkMode={darkMode} initialTab="xray" />} />
                  <Route path="/xray" element={<LaboratoryPage darkMode={darkMode} initialTab="xray" />} />

                  <Route path="/billing" element={<BillingPage darkMode={darkMode} />} />
                  <Route path="/staff" element={<StaffPage darkMode={darkMode} />} />

                  {/* PaddleOCR prescription document intake (isolated upload workflow) */}
                  <Route path="/prescription-ocr" element={<PrescriptionOcrPage {...pageProps} />} />

                  {/* MedGemma & deterministic safety clinical decision support */}
                  <Route path="/clinical-assistant" element={<ClinicalAssistantPage {...pageProps} />} />

                  {/* Phase 3 — MedGemma AI Clinical Assistant */}
                  <Route path="/clinical-ai" element={<AiClinicalAssistantPage {...pageProps} />} />

                  {/* Phase 2 — Geo Intelligence (Leaflet 2D + deck.gl 3D) */}
                  <Route path="/geo-intelligence" element={<GeoIntelligencePage {...pageProps} />} />

                  {/* Unified Patient Relations Module with legacy deep links */}
                  <Route
                    path="/patient-relations"
                    element={<PatientRelationsPage darkMode={darkMode} appointments={appointments} addToast={addToast} />}
                  />
                  <Route
                    path="/reports"
                    element={<PatientRelationsPage darkMode={darkMode} appointments={appointments} addToast={addToast} initialTab="reports" />}
                  />
                  <Route
                    path="/complaints"
                    element={<PatientRelationsPage darkMode={darkMode} appointments={appointments} addToast={addToast} initialTab="complaints" />}
                  />
                  <Route
                    path="/contact"
                    element={<PatientRelationsPage darkMode={darkMode} appointments={appointments} addToast={addToast} initialTab="contact" />}
                  />

                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppLayout />
      </BrowserRouter>
    </QueryClientProvider>
  );
}