import { useState, useEffect, useMemo } from "react";
import DuplicateAlert from "../components/patient/DuplicateAlert";
import PriorityBadge from "../components/patient/PriorityBadge";
import { generatePatientPDF } from "../utils/patientPDF";
import {
  calculateAge, calculateBMI, getBMICategory, getRiskLevel, getClinicalAlerts,
  getPatientLabReports, getLatestVisit, getOutstandingBalance, getVisitCount,
  visitCountLabel, statusColor, riskColor, PRIORITY_OPTIONS,
  findDuplicate, buildQRPayload, dispatchPatientsUpdate, ageDisplay,
} from "../utils/patientHelpers";
import { StatCard, StatusBadge, ActionButton, PageHeader, SearchInput, DataTable } from "../components/ui";
import { fetchPatients, createPatient, updatePatient, deletePatient } from "../api/patients";
import {
  buildPatientsCsv,
  buildPatientsJsonBackup,
  buildBackupFilename,
  downloadBackupFile,
} from "../utils/recordExport";

const STATUS_OPTIONS = ["All", "Active", "Waiting", "Admitted", "Discharged"];
const GENDER_OPTIONS = ["All", "Male", "Female", "Other"];
const PRIORITY_OPTIONS_ALL = ["All", "Emergency", "High", "Normal", "Low"];

/* PATIENTS_LOADER_HELPERS_START */
export const PATIENT_FETCH_TIMEOUT_MS = 10000;

const NETWORK_ERROR_PATTERN =
  /failed\s+to\s+fetch|networkerror|load\s+failed|network\s+request\s+failed|fetch\s+failed|err_connection|econnreset|etimedout/i;

const INTERNAL_DETAIL_PATTERN =
  /\b(select|insert|update|delete|from|where|postgres|postgresql|pg-pool|econnrefused|enotfound|etimedout|stack|at\s+\S+:\d+)\b|\/app\/|127\.0\.0\.1|localhost:\d+|password|secret|token/i;

export const PATIENT_LOAD_STATE_COPY = Object.freeze({
  api_unavailable: {
    badge: "API Unavailable",
    badgeTone: "rose",
    title: "Patient API unavailable",
    description:
      "Unable to reach the patient service or the request timed out. Verify the backend server is running and try again.",
    canRetry: true,
  },
  db_unavailable: {
    badge: "Database Unavailable",
    badgeTone: "amber",
    title: "Database unavailable",
    description:
      "The API server responded, but the patient database could not be reached. Patient records cannot be loaded until database connectivity is restored.",
    canRetry: true,
  },
  auth_required: {
    badge: "Sign-In Required",
    badgeTone: "amber",
    title: "Authentication required",
    description:
      "Your session is missing or expired. Please sign in again to access patient records.",
    canRetry: true,
  },
  forbidden: {
    badge: "Access Denied",
    badgeTone: "rose",
    title: "Access denied",
    description:
      "Your account does not have permission to view patient records. Contact an administrator if you require access.",
    canRetry: false,
  },
  api_error: {
    badge: "API Error",
    badgeTone: "rose",
    title: "Unable to load patients",
    description:
      "The patient service returned an unexpected error. Please try again shortly.",
    canRetry: true,
  },
});

export function mapApiPatient(p) {
  return {
    id: p.id,
    mrn: p.mrn,
    name: p.fullName || p.name || "",
    gender: p.gender ? p.gender.charAt(0).toUpperCase() + p.gender.slice(1) : "Unspecified",
    phone: p.phone || "—",
    disease: Array.isArray(p.chronicConditions) ? p.chronicConditions.join(", ") : (p.disease || "—"),
    address: p.address || "",
    bloodGroup: p.bloodType || "O+",
    allergies: Array.isArray(p.knownAllergies) ? p.knownAllergies.join(", ") : (p.allergies || "None"),
    emergencyContact: p.emergencyContactPhone || p.emergencyContact || "—",
    status: p.isActive ? "Active" : "Discharged",
    priority: p.priority || "Normal",
    registeredDate: p.createdAt ? p.createdAt.split("T")[0] : "",
  };
}

export function classifyPatientsLoadError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  const code = String(err?.data?.error?.code || err?.code || "").toUpperCase();
  const message = String(err?.data?.error?.message || err?.message || "");

  if (status === 401) return "auth_required";
  if (status === 403) return "forbidden";
  if (code === "DATABASE_UNAVAILABLE") return "db_unavailable";
  if (err?.isTimeout || err?.name === "TimeoutError") return "api_unavailable";
  if (status === 502 || status === 503 || status === 504) {
    return "api_unavailable";
  }
  if (status === null && (err instanceof TypeError || NETWORK_ERROR_PATTERN.test(message))) {
    return "api_unavailable";
  }
  return "api_error";
}

export function formatSafeSaveError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  if (status === 401) {
    return "Authentication required. Please sign in again before saving changes.";
  }
  if (status === 403) {
    return "You do not have permission to save patient records.";
  }
  if (status === 400 || status === 409 || status === 422) {
    const raw = String(err?.data?.error?.message || err?.message || "").trim();
    if (raw && raw.length <= 200 && !INTERNAL_DETAIL_PATTERN.test(raw)) {
      return `${raw} This record was not saved.`;
    }
    return "Please verify the patient details and try again. This record was not saved.";
  }
  const kind = classifyPatientsLoadError(err);
  if (kind === "db_unavailable") {
    return "The patient database is currently unavailable. This record was not saved.";
  }
  if (kind === "api_unavailable") {
    return "Unable to reach the patient service. This record was not saved.";
  }
  return "The patient service could not save this record. Please try again later.";
}

export async function executePatientsLoad({
  fetcher,
  params = { limit: 50 },
  timeoutMs = PATIENT_FETCH_TIMEOUT_MS,
  signal,
}) {
  const controller = new AbortController();
  let timedOut = false;
  let externallyCancelled = false;

  const onExternalAbort = () => {
    externallyCancelled = true;
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      return { status: "cancelled" };
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let onAbortReject;
  const abortPromise = new Promise((_, reject) => {
    onAbortReject = () => {
      const abortErr = new Error(timedOut ? "Patient request timed out" : "Patient request cancelled");
      abortErr.name = timedOut ? "TimeoutError" : "AbortError";
      abortErr.isTimeout = timedOut;
      reject(abortErr);
    };
    controller.signal.addEventListener("abort", onAbortReject, { once: true });
  });

  // Prevent unhandled rejections if the underlying request settles after abort/timeout.
  const requestPromise = Promise.resolve().then(() => fetcher(params, { signal: controller.signal }));
  requestPromise.catch(() => {});

  try {
    const res = await Promise.race([requestPromise, abortPromise]);
    if (externallyCancelled || signal?.aborted) {
      return { status: "cancelled" };
    }
    if (!res || res.success !== true || !Array.isArray(res.data)) {
      return { status: "api_error", patients: [] };
    }
    const mapped = res.data.map(mapApiPatient);
    return {
      status: mapped.length > 0 ? "success" : "empty",
      patients: mapped,
    };
  } catch (err) {
    if (externallyCancelled || (signal?.aborted && !timedOut)) {
      return { status: "cancelled" };
    }
    if (timedOut) {
      return { status: "api_unavailable", patients: [] };
    }
    if (err?.name === "AbortError") {
      return { status: "cancelled" };
    }
    return {
      status: classifyPatientsLoadError(err),
      patients: [],
    };
  } finally {
    clearTimeout(timeoutId);
    controller.signal.removeEventListener("abort", onAbortReject);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
/* PATIENTS_LOADER_HELPERS_END */

export default function PatientsPage({ darkMode }) {
  const [patients, setPatients] = useState([]);
  const [loadState, setLoadState] = useState("loading");
  const [reloadCount, setReloadCount] = useState(0);
  const handleGenerateReport = () => {
    if (!selectedPatient) return;

    generatePatientPDF(selectedPatient);
  };
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [genderFilter, setGenderFilter] = useState("All");
  const [priorityFilter, setPriorityFilter] = useState("All");
  const [viewMode, setViewMode] = useState("table");
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ id: "", name: "", age: "", gender: "Male", bloodGroup: "O+", phone: "", disease: "", address: "", status: "Active", priority: "Normal", emergencyContact: "", allergies: "", medicalHistory: "", visitNotes: "", photo: "" });
  const [apiError, setApiError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Direct patient load on mount with AbortController timeout and StrictMode-safe cleanup
  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setLoadState("loading");

    executePatientsLoad({
      fetcher: fetchPatients,
      params: { limit: 50 },
      timeoutMs: PATIENT_FETCH_TIMEOUT_MS,
      signal: controller.signal,
    }).then((outcome) => {
      if (!active || outcome.status === "cancelled") return;
      setPatients(outcome.patients || []);
      setLoadState(outcome.status);
      if (outcome.status === "success" || outcome.status === "empty") {
        dispatchPatientsUpdate();
      }
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadCount]);

  const handleRetryLoad = () => {
    setReloadCount((c) => c + 1);
  };

  const filtered = useMemo(() => patients.filter((p) => {
    const q = search.toLowerCase();
    const matchSearch = !q || p.name?.toLowerCase().includes(q) || p.id?.toLowerCase().includes(q) || p.phone?.includes(q) || p.disease?.toLowerCase().includes(q);
    const matchStatus = statusFilter === "All" || p.status === statusFilter;
    const matchGender = genderFilter === "All" || p.gender === genderFilter;
    const matchPriority = priorityFilter === "All" || p.priority === priorityFilter;
    return matchSearch && matchStatus && matchGender && matchPriority;
  }), [patients, search, statusFilter, genderFilter, priorityFilter]);

  const stats = useMemo(() => ({
    total: patients.length,
    active: patients.filter((p) => p.status === "Active").length,
    admitted: patients.filter((p) => p.status === "Admitted").length,
    discharged: patients.filter((p) => p.status === "Discharged").length,
    emergency: patients.filter((p) => p.priority === "Emergency").length,
  }), [patients]);

  const handleSubmit = async () => {
    if (!form.name || !form.age || !form.phone) {
      setApiError("Name, Age, and Phone are required.");
      return;
    }
    setApiError(null);
    setIsSubmitting(true);

    try {
      let serverData = null;
      if (form.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(form.id)) {
        const res = await updatePatient(form.id, form);
        if (!res?.success) throw new Error(res?.error?.message || "Failed to update record on server");
        serverData = res.data;
      } else {
        const res = await createPatient(form);
        if (!res?.success) throw new Error(res?.error?.message || "Failed to create record on server");
        serverData = res.data;
      }

      const savedPatient = {
        ...form,
        id: serverData?.id || form.id,
        mrn: serverData?.mrn || form.mrn,
        registeredDate: serverData?.createdAt ? serverData.createdAt.split("T")[0] : new Date().toISOString().split("T")[0],
      };

      setPatients((prev) => {
        const exists = prev.some((p) => p.id === savedPatient.id);
        return exists
          ? prev.map((p) => (p.id === savedPatient.id ? savedPatient : p))
          : [savedPatient, ...prev];
      });
      setLoadState("success");
      dispatchPatientsUpdate();

      setShowForm(false);
      setForm({ id: "", name: "", age: "", gender: "Male", bloodGroup: "O+", phone: "", disease: "", address: "", status: "Active", priority: "Normal", emergencyContact: "", allergies: "", medicalHistory: "", visitNotes: "", photo: "" });
    } catch (err) {
      // Do not fall back to local mock storage or expose raw internal errors.
      setApiError(formatSafeSaveError(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Deactivate this patient record?")) return;
    setActionError(null);
    try {
      const res = await deletePatient(id);
      if (res && res.success === false) {
        throw new Error(res?.error?.message || "Failed to deactivate patient record");
      }
      setPatients((prev) => {
        const next = prev.filter((p) => p.id !== id);
        if (next.length === 0 && loadState === "success") {
          setLoadState("empty");
        }
        return next;
      });
      if (selectedPatient?.id === id) {
        setSelectedPatient(null);
      }
      dispatchPatientsUpdate();
    } catch (err) {
      setActionError(formatSafeSaveError(err));
    }
  };

  const handleExportCsv = () => {
    if (!filtered.length) return;
    const csv = buildPatientsCsv(filtered);
    downloadBackupFile(csv, buildBackupFilename("medicare-patients-backup", "csv"), "csv");
  };

  const handleExportJson = () => {
    if (!filtered.length) return;
    const json = buildPatientsJsonBackup(filtered, {
      search: search || null,
      statusFilter,
      genderFilter,
      priorityFilter,
    });
    downloadBackupFile(json, buildBackupFilename("medicare-patients-backup", "json"), "json");
  };

  const columns = [
    { key: "id", label: "ID", render: (r) => <span className="font-mono text-xs text-slate-400">{r.id}</span> },
    { key: "name", label: "Name", render: (r) => <div><p className="font-medium text-slate-800">{r.name}</p><p className="text-xs text-slate-400">{r.gender} · {ageDisplay(r)}</p></div> },
    { key: "phone", label: "Phone" },
    { key: "disease", label: "Condition", render: (r) => <span className="text-sm">{r.disease || "—"}</span> },
    { key: "priority", label: "Priority", render: (r) => <PriorityBadge level={r.priority} /> },
    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
  ];

  const activeErrorMeta = PATIENT_LOAD_STATE_COPY[loadState] || null;
  const statusBadgeTone =
    loadState === "success" || loadState === "empty"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
      : loadState === "loading"
      ? "bg-slate-50 text-slate-600 border-slate-200"
      : activeErrorMeta?.badgeTone === "amber"
      ? "bg-amber-50 text-amber-700 border-amber-200"
      : "bg-rose-50 text-rose-700 border-rose-200";
  const statusDotTone =
    loadState === "success" || loadState === "empty"
      ? "bg-emerald-500"
      : loadState === "loading"
      ? "bg-slate-400 animate-pulse"
      : activeErrorMeta?.badgeTone === "amber"
      ? "bg-amber-500"
      : "bg-rose-500";
  const statusBadgeLabel =
    loadState === "success" || loadState === "empty"
      ? "API Online"
      : loadState === "loading"
      ? "Connecting..."
      : activeErrorMeta?.badge || "API Error";

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Patient Management"
        subtitle="Clinical patient records, priority triage, and live directory"
        icon="patients"
        actions={
          <>
            <div className="flex items-center frost-panel rounded-full p-1">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-full transition-all ${
                  viewMode === "table"
                    ? "aura-btn-primary text-white"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                Table
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-full transition-all ${
                  viewMode === "cards"
                    ? "aura-btn-primary text-white"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                Cards
              </button>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${statusBadgeTone}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${statusDotTone}`} />
              {statusBadgeLabel}
            </span>
            <ActionButton
              icon={() => "＋"}
              label="Add Patient"
              primary
              onClick={() => {
                setApiError(null);
                setForm({
                  id: "",
                  name: "",
                  age: "",
                  gender: "Male",
                  bloodGroup: "O+",
                  phone: "",
                  disease: "",
                  address: "",
                  status: "Active",
                  priority: "Normal",
                  emergencyContact: "",
                  allergies: "",
                  medicalHistory: "",
                  visitNotes: "",
                  photo: "",
                });
                setShowForm(true);
              }}
            />
            <ActionButton
              icon={() => "↓"}
              label="Export CSV"
              variant="ghost"
              size="sm"
              onClick={handleExportCsv}
              disabled={filtered.length === 0}
            />
            <ActionButton
              icon={() => "↓"}
              label="Export JSON"
              variant="ghost"
              size="sm"
              onClick={handleExportJson}
              disabled={filtered.length === 0}
            />
          </>
        }
      />

      {actionError && (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-rose-200/80 dark:border-rose-500/30 bg-rose-50/90 dark:bg-rose-500/15 px-4 py-3 text-xs text-rose-900 dark:text-rose-200 flex items-center justify-between gap-3"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-semibold text-rose-700 dark:text-rose-300 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 mb-7">
        <StatCard label="Total Patients" value={stats.total} icon="users" color="primary" />
        <StatCard label="Active" value={stats.active} icon="check" color="emerald" />
        <StatCard label="Admitted" value={stats.admitted} icon="activity" color="amber" />
        <StatCard label="Discharged" value={stats.discharged} icon="check" color="slate" />
        <StatCard
          label="Emergency"
          value={stats.emergency}
          icon="alert"
          color="rose"
          trend={stats.emergency > 0 ? 100 : 0}
        />
      </div>

      <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[240px]">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by name, ID, phone, or condition..."
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          value={genderFilter}
          onChange={(e) => setGenderFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          {GENDER_OPTIONS.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          {PRIORITY_OPTIONS_ALL.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        {search && (
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {filtered.length} result(s)
          </span>
        )}
      </div>

      {loadState === "loading" ? (
        <div className="frost-panel rounded-2xl p-10 text-center" role="status">
          <div className="w-7 h-7 rounded-full border-2 border-primary-500 border-t-transparent animate-spin mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            Loading patient records...
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Fetching live records from the patient service.
          </p>
        </div>
      ) : activeErrorMeta ? (
        <div
          role="alert"
          className={`frost-panel rounded-2xl border p-6 ${
            activeErrorMeta.badgeTone === "amber"
              ? "border-amber-300/80 dark:border-amber-500/35 bg-amber-50/85 dark:bg-amber-500/10 text-amber-900 dark:text-amber-200"
              : "border-rose-300/80 dark:border-rose-500/35 bg-rose-50/85 dark:bg-rose-500/10 text-rose-900 dark:text-rose-200"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold">{activeErrorMeta.title}</h3>
              <p className="text-xs mt-1 opacity-90 leading-relaxed max-w-2xl">
                {activeErrorMeta.description}
              </p>
            </div>
            {activeErrorMeta.canRetry && (
              <button
                type="button"
                onClick={handleRetryLoad}
                className="pill-white px-4 py-2 text-xs font-semibold rounded-full border border-white/90"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      ) : loadState === "empty" ? (
        <div className="frost-panel rounded-2xl p-10 text-center">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            No patients found
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            The patient database is connected, and no patient records have been registered yet.
          </p>
        </div>
      ) : viewMode === "table" ? (
        <DataTable
          columns={columns}
          data={filtered}
          onRowClick={setSelectedPatient}
          emptyMessage="No patients match your filters."
          actions={(row) => (
            <div className="flex gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedPatient(row);
                }}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/70 dark:border-slate-700 hover:border-primary-400 hover:text-primary-600 transition-colors"
              >
                View
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setApiError(null);
                  setForm({ ...row });
                  setShowForm(true);
                }}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/70 dark:border-slate-700 hover:border-amber-400 hover:text-amber-700 transition-colors"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDelete(row.id);
                }}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/70 dark:border-slate-700 hover:border-rose-400 hover:text-rose-600 transition-colors"
              >
                Del
              </button>
            </div>
          )}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((p) => (
            <button
              type="button"
              key={p.id}
              onClick={() => setSelectedPatient(p)}
              className="relative overflow-hidden frost-panel frost-panel-interactive rounded-2xl p-5 text-left group"
            >
              <div className="flex items-start gap-3 mb-3.5">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-white font-semibold text-sm shrink-0 shadow-sm">
                  {p.name?.charAt(0) || "?"}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-slate-900 dark:text-white truncate">{p.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {p.gender} · {ageDisplay(p)} · {p.bloodGroup}
                  </p>
                </div>
                {p.priority === "Emergency" && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-700">
                    Emergency
                  </span>
                )}
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Condition</span>
                  <span className="text-slate-700 dark:text-slate-200 font-medium">{p.disease || "—"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Phone</span>
                  <span className="text-slate-700 dark:text-slate-200 font-mono tabular-nums">{p.phone}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Address</span>
                  <span className="text-slate-700 dark:text-slate-200 truncate max-w-[140px]">
                    {p.address || "—"}
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between mt-3.5 pt-3 border-t border-slate-200/60 dark:border-slate-700/60">
                <StatusBadge status={p.status} size="sm" />
                <PriorityBadge level={p.priority} />
              </div>
              <div className="absolute inset-x-0 bottom-0 h-0.5 bg-gradient-to-r from-[#5daeff] to-[#2589ff] scale-x-0 group-hover:scale-x-100 transition-transform duration-300 origin-left" />
            </button>
          ))}
        </div>
      )}

      {loadState === "success" && (
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-4 text-center tabular-nums">
          Showing {filtered.length} of {patients.length} patients
        </p>
      )}

      {/* Slide-over Patient Profile Drawer */}
      {selectedPatient && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-md flex justify-end animate-fade-in"
          onClick={() => setSelectedPatient(null)}
        >
          <div
            className="w-full max-w-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-l border-white/80 dark:border-slate-700/80 shadow-modal h-full overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200/70 dark:border-slate-700/60 px-6 py-4 flex items-center justify-between z-10">
              <h3 className="font-semibold text-slate-900 dark:text-white">Patient Profile</h3>
              <button
                type="button"
                aria-label="Close patient profile"
                onClick={() => setSelectedPatient(null)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center transition-colors text-slate-500"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 space-y-6">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-white text-2xl font-semibold shadow-md shadow-primary-500/25">
                  {selectedPatient.name?.charAt(0) || "?"}
                </div>
                <div className="min-w-0">
                  <h2 className="text-xl font-semibold text-slate-900 dark:text-white truncate">
                    {selectedPatient.name}
                  </h2>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {selectedPatient.id} · {selectedPatient.gender} · {ageDisplay(selectedPatient)}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {[
                  ["Blood Group", selectedPatient.bloodGroup],
                  ["Phone", selectedPatient.phone],
                  ["Disease", selectedPatient.disease],
                  ["Priority", selectedPatient.priority],
                  ["Status", selectedPatient.status],
                  ["Address", selectedPatient.address],
                  ["Allergies", selectedPatient.allergies || "None"],
                  ["Emergency Contact", selectedPatient.emergencyContact || "—"],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    className="bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-3"
                  >
                    <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">{k}</p>
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100 mt-0.5">{v || "—"}</p>
                  </div>
                ))}
              </div>
              {selectedPatient.timeline?.length > 0 && (
                <div>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
                    Medical Timeline
                  </p>
                  <div className="relative pl-5 space-y-0 max-h-48 overflow-y-auto">
                    {selectedPatient.timeline.slice(-10).map((event, i, arr) => (
                      <div key={event.id} className="relative pb-4 last:pb-0">
                        {i < arr.length - 1 && (
                          <div className="absolute left-[3px] top-3 bottom-0 w-px bg-slate-200 dark:bg-slate-700" />
                        )}
                        <div
                          className={`absolute left-0 top-1.5 w-2 h-2 rounded-full border-2 ${
                            event.type === "Appointment"
                              ? "border-primary-500"
                              : event.type === "Registration"
                              ? "border-emerald-500"
                              : "border-amber-500"
                          } bg-white dark:bg-slate-900`}
                        />
                        <div className="text-xs">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">{event.title}</span>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{event.details}</p>
                          <p className="text-[10px] text-slate-400 mt-0.5 font-mono">{event.date}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2.5">
                <ActionButton
                  icon={() => null}
                  label="Edit Record"
                  primary
                  onClick={() => {
                    setForm({ ...selectedPatient });
                    setShowForm(true);
                    setSelectedPatient(null);
                  }}
                />
                <ActionButton
                  icon={() => null}
                  label="Generate Report"
                  variant="ghost"
                  onClick={handleGenerateReport}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Register / Edit Patient Modal */}
      {showForm && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setShowForm(false)}
        >
          <div
            className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-white/80 dark:border-slate-700/80 rounded-3xl shadow-modal w-full max-w-2xl max-h-[90vh] overflow-y-auto animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200/70 dark:border-slate-700/60">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                {form.id ? "Edit Patient" : "Register New Patient"}
              </h3>
              <button
                type="button"
                aria-label="Close patient form"
                onClick={() => setShowForm(false)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { label: "Patient ID", name: "id", disabled: !!form.id },
                  { label: "Full Name", name: "name" },
                  { label: "Age", name: "age", type: "number" },
                  { label: "Phone", name: "phone" },
                  { label: "Disease/Condition", name: "disease" },
                  { label: "Address", name: "address" },
                  { label: "Emergency Contact", name: "emergencyContact" },
                  { label: "Allergies", name: "allergies" },
                ].map((f) => (
                  <div key={f.name}>
                    <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                      {f.label}
                    </label>
                    <input
                      type={f.type || "text"}
                      name={f.name}
                      value={form[f.name] || ""}
                      onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                      disabled={f.disabled}
                      className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl disabled:opacity-60"
                    />
                  </div>
                ))}
                <div>
                  <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    Gender
                  </label>
                  <select
                    name="gender"
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                    className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl"
                  >
                    {["Male", "Female", "Other"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    Blood Group
                  </label>
                  <select
                    name="bloodGroup"
                    value={form.bloodGroup}
                    onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                    className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl"
                  >
                    {["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    Status
                  </label>
                  <select
                    name="status"
                    value={form.status}
                    onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                    className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl"
                  >
                    {["Active", "Waiting", "Admitted", "Discharged"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    Priority
                  </label>
                  <select
                    name="priority"
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                    className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl"
                  >
                    {["Normal", "Low", "High", "Emergency"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  Visit Notes
                </label>
                <textarea
                  name="visitNotes"
                  value={form.visitNotes || ""}
                  onChange={(e) => setForm({ ...form, [e.target.name]: e.target.value })}
                  rows={3}
                  className="aura-input w-full mt-1 px-3.5 py-2.5 text-sm rounded-xl"
                />
              </div>
              {apiError && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 text-rose-800 dark:text-rose-200 text-xs font-medium">
                  <p className="font-semibold text-rose-900 dark:text-rose-100">Server Save Error</p>
                  <p className="mt-0.5">{apiError}</p>
                </div>
              )}
              <div className="flex gap-3 pt-2">
                <ActionButton
                  icon={() => null}
                  label={isSubmitting ? "Saving to Server..." : form.id ? "Update Patient" : "Register Patient"}
                  primary
                  onClick={handleSubmit}
                  disabled={isSubmitting}
                />
                <ActionButton
                  icon={() => null}
                  label="Cancel"
                  variant="ghost"
                  onClick={() => setShowForm(false)}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
