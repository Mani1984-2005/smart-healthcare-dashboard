import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Users,
  Stethoscope,
  BedDouble,
  Calendar,
  CreditCard,
  TrendingUp,
  Zap,
  Pill,
  FlaskConical,
  ScanLine,
  UserPlus,
  RefreshCw,
  Info,
} from "lucide-react";
import { getSymptomSuggestion } from "../utils/symptomSuggestion";
import LiveClock from "../components/LiveClock";
import AnnouncementsPanel from "../components/AnnouncementsPanel";
import { StatusBadge, ActionButton, SearchInput, DataTable, ConfirmDialog } from "../components/ui";
import KPICard from "../components/dashboard/KPICard";
import Widget from "../components/dashboard/Widget";
import CriticalAlerts from "../components/dashboard/CriticalAlerts";
import SystemHealthPanel from "../components/dashboard/SystemHealthPanel";
import { SkeletonKPI, SkeletonWidget, SkeletonTable } from "../components/dashboard/SkeletonLoader";
import { fetchPatients } from "../api/patients";
import { mapApiPatient } from "./PatientsPage";
import { fetchDoctors } from "../api/doctors";
import {
  fetchAppointments,
  bookAppointment,
  cancelAppointment,
  rescheduleAppointment,
} from "../api/appointments";
import { fetchBillingSummary } from "../api/billingApi";
import { fetchAnalyticsDashboard } from "../api/analytics";

function InlineAreaChart({ data, color = "#2589ff", height = 80 }) {
  if (!data || data.length === 0) return null;
  const values = data.map((d) => d.value);
  const labels = data.map((d) => d.label);
  const maxVal = Math.max(...values, 1);
  const w = 500;
  const h = height;
  const padT = 4;
  const padB = 4;
  const xScale = (i) => (data.length <= 1 ? w / 2 : (i / (data.length - 1)) * (w - 40) + 20);
  const yScale = (v) => h - padB - (v / maxVal) * (h - padT - padB);
  const points = values.map((v, i) => `${xScale(i)},${yScale(v)}`).join(" ");
  const areaPoints = `20,${h - padB} ${points} ${xScale(values.length - 1)},${h - padB}`;

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible" style={{ height }}>
        <defs>
          <linearGradient id={`area-${color.replace("#", "")}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[...new Set([0, Math.round(maxVal / 2), maxVal])].map((v, i) => (
          <line
            key={`grid-${i}-${v}`}
            x1="20"
            x2={w - 20}
            y1={yScale(v)}
            y2={yScale(v)}
            stroke="currentColor"
            strokeOpacity="0.08"
            strokeDasharray="3 3"
          />
        ))}
        <polygon points={areaPoints} fill={`url(#area-${color.replace("#", "")})`} />
        <polyline fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" points={points} />
      </svg>
      <div className="flex justify-between px-2 mt-1 text-[10px] text-slate-400">
        {labels.map((l, i) => <span key={`${l}-${i}`}>{l}</span>)}
      </div>
    </div>
  );
}

function InlineBarChart({ data, height = 100 }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="flex items-end gap-2.5 pt-2" style={{ height }}>
      {data.map((d, i) => (
        <div key={i} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
          <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
            {d.display ?? d.value}
          </span>
          <div className="w-full rounded-t-lg bg-slate-200/70 dark:bg-slate-700/60 overflow-hidden flex-1 flex items-end">
            <div
              className="w-full rounded-t-lg transition-all duration-500"
              style={{
                height: `${Math.max((d.value / max) * 100, 8)}%`,
                backgroundColor: d.color || "#2589ff",
              }}
            />
          </div>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-full font-medium">
            {d.label}
          </span>
        </div>
      ))}
    </div>
  );
}

function getErrorText(err, fallback) {
  if (!err) return fallback;
  if (err.status === 401) return "Session expired or unauthorized.";
  if (err.status === 403) return "Access restricted for your role.";
  return err.data?.error?.message || err.data?.message || err.message || fallback;
}

export default function DashboardPage({
  darkMode,
  userRole = "Admin",
  selectedDoctorFromPage,
  setSelectedDoctorFromPage,
  addToast,
}) {
  const isPatient = userRole === "Patient";
  const queryClient = useQueryClient();

  const [selectedDoctor, setSelectedDoctor] = useState(null);
  const [doctorSearch, setDoctorSearch] = useState("");
  const [specialization, setSpecialization] = useState("All");
  const [selectedPatientId, setSelectedPatientId] = useState("");
  const [appointmentDate, setAppointmentDate] = useState(new Date().toISOString().split("T")[0]);
  const [appointmentTime, setAppointmentTime] = useState("10:00");
  const [reason, setReason] = useState("");
  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("All");

  const {
    data: rawPatients = [],
    isLoading: patientsLoading,
    isError: patientsUnavailable,
  } = useQuery({
    queryKey: ["patients", { limit: 50 }],
    queryFn: ({ signal }) => {
      const controller = new AbortController();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", () => controller.abort(), { once: true });
      }
      return fetchPatients({ limit: 50 }, { signal: controller.signal });
    },
    staleTime: 60_000,
    retry: 1,
  });

  const patients = useMemo(() => {
    const list = Array.isArray(rawPatients)
      ? rawPatients
      : Array.isArray(rawPatients?.data)
        ? rawPatients.data
        : [];
    return list.map(mapApiPatient);
  }, [rawPatients]);

  useEffect(() => {
    if (!selectedPatientId && patients.length > 0) {
      setSelectedPatientId(patients[0].id);
    }
  }, [patients, selectedPatientId]);

  const {
    data: doctors = [],
    isLoading: doctorsLoading,
    isError: doctorsUnavailable,
  } = useQuery({
    queryKey: ["doctors"],
    queryFn: () => fetchDoctors(),
    staleTime: 60_000,
    retry: 1,
  });

  const {
    data: appointments = [],
    isLoading: appointmentsLoading,
    isError: appointmentsUnavailable,
    refetch: refetchAppointments,
  } = useQuery({
    queryKey: ["appointments"],
    queryFn: () => fetchAppointments(),
    staleTime: 30_000,
    retry: 1,
  });

  const {
    data: billingSummary,
    isError: billingUnavailable,
    error: billingError,
  } = useQuery({
    queryKey: ["billing-summary"],
    queryFn: fetchBillingSummary,
    staleTime: 60_000,
    retry: 1,
  });

  const {
    data: analyticsData,
    isError: analyticsUnavailable,
  } = useQuery({
    queryKey: ["analytics-dashboard"],
    queryFn: fetchAnalyticsDashboard,
    staleTime: 60_000,
    retry: 1,
  });

  useEffect(() => {
    if (selectedDoctorFromPage) {
      setSelectedDoctor(selectedDoctorFromPage);
      setSelectedDoctorFromPage?.(null);
    }
  }, [selectedDoctorFromPage, setSelectedDoctorFromPage]);

  const bookMutation = useMutation({
    mutationFn: bookAppointment,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appointments"] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: ({ id }) => cancelAppointment(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appointments"] });
    },
  });

  const rescheduleMutation = useMutation({
    mutationFn: ({ id, date, time }) => rescheduleAppointment(id, { date, time }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appointments"] });
    },
  });

  const specializations = useMemo(
    () => ["All", ...new Set(doctors.map((d) => d.specialty).filter(Boolean))],
    [doctors]
  );

  const filteredDoctors = useMemo(
    () =>
      doctors.filter((d) => {
        const matchesSpec = specialization === "All" || d.specialty === specialization;
        const matchesName =
          !doctorSearch.trim() ||
          String(d.name || "").toLowerCase().includes(doctorSearch.toLowerCase()) ||
          String(d.specialty || "").toLowerCase().includes(doctorSearch.toLowerCase());
        return matchesSpec && matchesName;
      }),
    [doctors, specialization, doctorSearch]
  );

  const symptomSuggestion = useMemo(
    () => (reason.trim() ? getSymptomSuggestion(reason) : null),
    [reason]
  );

  const handleBooking = async () => {
    if (!selectedPatientId) {
      addToast?.("Missing patient", "Select a patient before booking.", "warning");
      return;
    }
    if (!selectedDoctor) {
      addToast?.("Missing doctor", "Select a doctor first.", "warning");
      return;
    }
    if (!appointmentDate || !appointmentTime) {
      addToast?.("Missing schedule", "Select a date and time.", "warning");
      return;
    }

    try {
      if (rescheduleTarget) {
        await rescheduleMutation.mutateAsync({
          id: rescheduleTarget.id,
          date: appointmentDate,
          time: appointmentTime,
        });
        addToast?.("Appointment rescheduled", "Schedule updated in backend.", "success");
        setRescheduleTarget(null);
      } else {
        await bookMutation.mutateAsync({
          patientId: selectedPatientId,
          doctorId: selectedDoctor.id,
          doctorName: selectedDoctor.name,
          specialty: selectedDoctor.specialty,
          date: appointmentDate,
          time: appointmentTime,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        });
        addToast?.("Appointment booked", `Scheduled with ${selectedDoctor.name}.`, "success");
      }
      setReason("");
    } catch (err) {
      addToast?.("Booking failed", getErrorText(err, "Unable to save appointment."), "error");
    }
  };

  const handleCancelAppointment = async (row) => {
    try {
      await cancelMutation.mutateAsync({ id: row.id });
      addToast?.("Appointment cancelled", "Appointment removed from active queue.", "info");
    } catch (err) {
      addToast?.("Cancel failed", getErrorText(err, "Unable to cancel appointment."), "error");
    }
  };

  const startReschedule = (row) => {
    setRescheduleTarget(row);
    setAppointmentDate((row.appointment_date || row.date || new Date().toISOString().split("T")[0]).slice(0, 10));
    setAppointmentTime(row.appointment_time || row.time || "10:00");
    document.getElementById("booking-section")?.scrollIntoView({ behavior: "smooth" });
  };

  const normalizedAppointments = useMemo(
    () =>
      appointments.map((a) => ({
        id: a.id,
        token: a.token || String(a.id || "").slice(0, 8).toUpperCase(),
        patient: a.patient_name || a.patientName || a.patient_id || "—",
        doctor: a.doctor_name || a.doctorName || "—",
        date: (a.appointment_date || a.date || "").slice(0, 10),
        time: a.appointment_time || a.time || "—",
        symptoms: a.reason || a.notes || "—",
        status: a.status || "scheduled",
      })),
    [appointments]
  );

  const filteredHistory = useMemo(() => {
    const q = historySearch.toLowerCase();
    return normalizedAppointments.filter((a) => {
      const matchesStatus =
        historyStatus === "All" || a.status.toLowerCase() === historyStatus.toLowerCase();
      const matchesQ =
        !q ||
        a.patient.toLowerCase().includes(q) ||
        a.doctor.toLowerCase().includes(q) ||
        a.token.toLowerCase().includes(q);
      return matchesStatus && matchesQ;
    });
  }, [normalizedAppointments, historySearch, historyStatus]);

  const weeklyTrend = useMemo(() => {
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const counts = Array(7).fill(0);
    normalizedAppointments.forEach((a) => {
      if (!a.date) return;
      const d = new Date(a.date);
      if (!Number.isNaN(d.getTime())) counts[d.getDay()] += 1;
    });
    return dayNames.map((name, i) => ({ label: name, value: counts[i] }));
  }, [normalizedAppointments]);

  const deptData = useMemo(() => {
    const specs = [...new Set(doctors.map((d) => d.specialty).filter(Boolean))];
    const colors = ["#2589ff", "#10b981", "#0ea5e9", "#f59e0b", "#3b82f6", "#64748b"];
    return specs.slice(0, 6).map((s, idx) => {
      const count = doctors.filter((d) => d.specialty === s).length;
      return {
        label: s.split(" ")[0],
        value: count,
        display: `${count} Dr`,
        color: colors[idx % colors.length],
      };
    });
  }, [doctors]);

  const today = new Date().toISOString().slice(0, 10);
  const todayPatients = patients.filter((p) => (p.registeredDate || "").slice(0, 10) === today).length;
  const scheduledCount = normalizedAppointments.filter((a) => a.status === "scheduled" || a.status === "confirmed").length;
  const completedCount = normalizedAppointments.filter((a) => a.status === "completed").length;

  const kpiCards = [
    {
      label: "Billed Revenue",
      value: billingUnavailable ? "Unavailable" : billingSummary?.billed ?? 0,
      icon: <CreditCard size={18} />,
      color: "emerald",
      format: (v) =>
        typeof v === "string"
          ? v
          : new Intl.NumberFormat("en-US", { style: "currency", currency: billingSummary?.currency || "USD" }).format(v || 0),
      sub: billingUnavailable ? getErrorText(billingError, "Billing API unavailable") : `${billingSummary?.invoiceCount ?? 0} invoices`,
    },
    {
      label: "Registered Patients",
      value: patientsUnavailable ? "Unavailable" : patients.length,
      icon: <Users size={18} />,
      color: "primary",
      sub: patientsUnavailable ? "Patient API offline" : `${todayPatients} registered today`,
    },
    {
      label: "Active Doctors",
      value: doctorsUnavailable ? "Unavailable" : doctors.length,
      icon: <Stethoscope size={18} />,
      color: "cyan",
      sub: doctorsUnavailable ? "Doctors API offline" : `${specializations.length - 1} specialties`,
    },
    {
      label: "Bed Occupancy",
      value: "Unavailable",
      icon: <BedDouble size={18} />,
      color: "amber",
      sub: "No backend bed/ward API",
    },
    {
      label: "Appointments",
      value: appointmentsUnavailable ? "Unavailable" : normalizedAppointments.length,
      icon: <Calendar size={18} />,
      color: "blue",
      sub: appointmentsUnavailable ? "Appointments API offline" : `${scheduledCount} active, ${completedCount} completed`,
    },
    {
      label: "Clinical AI Analyses",
      value: analyticsUnavailable ? "Unavailable" : analyticsData?.totals?.totalAnalyses ?? 0,
      icon: <Activity size={18} />,
      color: "rose",
      sub: analyticsUnavailable
        ? "Analytics API unavailable"
        : `${analyticsData?.totals?.totalAllergyWarnings ?? 0} allergy alerts`,
    },
  ];

  const appointmentColumns = [
    {
      key: "token",
      label: "Ref",
      render: (r) => <span className="font-mono text-primary-600 dark:text-primary-400 font-semibold">{r.token}</span>,
    },
    { key: "patient", label: "Patient" },
    { key: "doctor", label: "Doctor" },
    { key: "date", label: "Date" },
    { key: "time", label: "Time" },
    { key: "symptoms", label: "Reason" },
    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} />, badge: true },
  ];

  const loading = patientsLoading && doctorsLoading && appointmentsLoading;

  return loading ? (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="h-12 w-72 bg-white/60 dark:bg-slate-800/60 rounded-2xl animate-pulse mb-8" />
      <SkeletonKPI />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
        <div className="lg:col-span-2"><SkeletonWidget /></div>
        <SkeletonWidget />
      </div>
      <SkeletonTable />
    </div>
  ) : (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      {/* Executive Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-7 pb-5 border-b border-slate-200/70 dark:border-slate-700/60">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-white shadow-md shadow-primary-500/25">
            <Activity size={22} />
          </div>
          <div>
            <h1 className="text-2xl sm:text-[28px] font-light text-slate-900 dark:text-white tracking-tight leading-tight">
              Executive Dashboard
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
              {userRole} · Live hospital operations overview
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <LiveClock darkMode={darkMode} />
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 mb-7">
        {kpiCards.map((kpi) => <KPICard key={kpi.label} {...kpi} />)}
      </div>

      {/* Analytics & Department Coverage */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <Widget title="Billing Overview" icon={<TrendingUp size={16} className="text-emerald-500" />} className="lg:col-span-1">
          {billingUnavailable ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
              {getErrorText(billingError, "Billing summary unavailable.")}
            </p>
          ) : (
            <div className="space-y-3 pt-2 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Total Billed</span>
                <strong className="text-slate-900 dark:text-white">${Number(billingSummary?.billed || 0).toLocaleString()}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Collected</span>
                <strong className="text-emerald-600 dark:text-emerald-400">${Number(billingSummary?.collected || 0).toLocaleString()}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Outstanding</span>
                <strong className="text-amber-600 dark:text-amber-400">${Number(billingSummary?.outstanding || 0).toLocaleString()}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Collection Rate</span>
                <strong className="text-primary-600 dark:text-primary-400">{billingSummary?.collectionRate ?? 0}%</strong>
              </div>
            </div>
          )}
        </Widget>

        <Widget title="Clinical Safety & AI Analytics" icon={<Activity size={16} className="text-primary-500" />} className="lg:col-span-1">
          {analyticsUnavailable ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
              Clinical analytics unavailable for your role or service offline.
            </p>
          ) : (
            <div className="space-y-3 pt-2 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Prescriptions Analyzed</span>
                <strong className="text-slate-900 dark:text-white">{analyticsData?.totals?.totalAnalyses ?? 0}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Avg Extraction Confidence</span>
                <strong className="text-primary-600 dark:text-primary-400">{analyticsData?.totals?.avgConfidence ?? 0}%</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Allergy Warnings</span>
                <strong className="text-rose-600 dark:text-rose-400">{analyticsData?.totals?.totalAllergyWarnings ?? 0}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Drug Interactions</span>
                <strong className="text-amber-600 dark:text-amber-400">{analyticsData?.totals?.totalInteractions ?? 0}</strong>
              </div>
            </div>
          )}
        </Widget>

        <Widget title="Weekly Appointment Trend" icon={<TrendingUp size={16} className="text-primary-500" />} className="lg:col-span-1">
          {deptData.length === 0 && normalizedAppointments.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
              No active doctor specialties or appointments loaded.
            </p>
          ) : (
            <div className="space-y-3">
              <InlineAreaChart data={weeklyTrend} color="#2589ff" height={64} />
              {deptData.length > 0 && <InlineBarChart data={deptData} height={68} />}
            </div>
          )}
        </Widget>
      </div>

      {/* Alerts + Live Patients + Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <div className="lg:col-span-1"><CriticalAlerts patients={patients} appointments={normalizedAppointments} /></div>
        <div className="lg:col-span-1">
          <Widget
            title="Recent Patients"
            icon={<Users size={16} className="text-primary-500" />}
            actions={<span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{patientsUnavailable ? "API offline" : `${patients.length} total`}</span>}
          >
            {patientsUnavailable ? (
              <div className="text-center py-8 px-2">
                <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">Patient database unavailable</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Live patient records will appear once PostgreSQL connectivity is restored.
                </p>
              </div>
            ) : patients.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-xs text-slate-500 dark:text-slate-400">No patients registered yet</p>
              </div>
            ) : (
              <div className="space-y-2">
                {patients.slice(0, 5).map((p) => (
                  <div key={p.id} className="flex items-center gap-3 py-2 border-b border-slate-200/50 dark:border-slate-700/50 last:border-0">
                    <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center text-white text-xs font-bold shrink-0">{p.name?.charAt(0) || "?"}</div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">{p.name}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{p.disease || "—"} · {p.phone}</p>
                    </div>
                    <StatusBadge status={p.status || "Active"} size="sm" />
                  </div>
                ))}
              </div>
            )}
          </Widget>
        </div>
        <div className="lg:col-span-1"><SystemHealthPanel patientsUnavailable={patientsUnavailable} /></div>
      </div>

      {/* Unsupported Modules Notice + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <div className="lg:col-span-2">
          <Widget title="Operational Telemetry Status" icon={<Info size={15} className="text-primary-500" />}>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-700/60">
                <p className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <BedDouble size={14} className="text-amber-500" /> Bed & ICU Capacity
                </p>
                <p className="text-slate-500 dark:text-slate-400 mt-1">
                  Unavailable — no backend bed/ward management endpoint exists.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-700/60">
                <p className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Pill size={14} className="text-amber-500" /> Pharmacy Stock
                </p>
                <p className="text-slate-500 dark:text-slate-400 mt-1">
                  Unavailable — no hospital-wide inventory summary endpoint exists.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-700/60">
                <p className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Zap size={14} className="text-amber-500" /> Live Activity Feed
                </p>
                <p className="text-slate-500 dark:text-slate-400 mt-1">
                  Unavailable — no real-time activity feed endpoint exists.
                </p>
              </div>
            </div>
          </Widget>
        </div>

        <Widget title="Quick Actions" icon={<Zap size={15} className="text-primary-500" />}>
          <div className="flex flex-col gap-2">
            <ActionButton icon={(props) => <Calendar {...props} />} label="Book Appointment" primary onClick={() => document.getElementById("booking-section")?.scrollIntoView({ behavior: "smooth" })} className="w-full justify-start" />
            <ActionButton icon={(props) => <ScanLine {...props} />} label="Prescription OCR" onClick={() => { const e = new CustomEvent("navigate", { detail: "Prescription OCR" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <Stethoscope {...props} />} label="Clinical AI" onClick={() => { const e = new CustomEvent("navigate", { detail: "Clinical AI" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <UserPlus {...props} />} label="Register Patient" onClick={() => { const e = new CustomEvent("navigate", { detail: "Patients" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <FlaskConical {...props} />} label="Laboratory" onClick={() => { const e = new CustomEvent("navigate", { detail: "Laboratory" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <CreditCard {...props} />} label="Billing" onClick={() => { const e = new CustomEvent("navigate", { detail: "Billing" }); window.dispatchEvent(e); }} className="w-full justify-start" />
          </div>
        </Widget>
      </div>

      {/* Appointment Queue */}
      <div className="mb-7">
        <Widget
          title="Appointment Queue"
          icon={<Calendar size={15} className="text-primary-500" />}
          actions={
            <button
              type="button"
              onClick={() => refetchAppointments()}
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary-600 hover:text-primary-700"
            >
              <RefreshCw size={12} /> Refresh
            </button>
          }
        >
          <DataTable
            columns={appointmentColumns}
            data={normalizedAppointments}
            emptyMessage={appointmentsUnavailable ? "Unable to load appointments." : "No appointments booked yet."}
            actions={(row) => (
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => startReschedule(row)}
                  className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-amber-50 hover:text-amber-700"
                >
                  Reschedule
                </button>
                <button
                  type="button"
                  onClick={() => setCancelTarget(row)}
                  className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700"
                >
                  Cancel
                </button>
              </div>
            )}
          />
        </Widget>
      </div>

      {/* Booking & History Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-7" id="booking-section">
        {!isPatient && (
          <div className="frost-panel rounded-2xl p-6">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-5 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-primary-500" />
              {rescheduleTarget ? `Reschedule Appointment (${rescheduleTarget.token})` : "Book Appointment"}
            </h3>

            <div className="space-y-4 mb-5">
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="flex-1">
                  <SearchInput value={doctorSearch} onChange={setDoctorSearch} placeholder="Search doctor..." />
                </div>
                <select
                  value={specialization}
                  onChange={(e) => setSpecialization(e.target.value)}
                  className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
                >
                  {specializations.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-48 overflow-y-auto pr-1">
                {filteredDoctors.map((doctor) => (
                  <button
                    key={doctor.id}
                    type="button"
                    onClick={() => setSelectedDoctor(doctor)}
                    className={`selector-pill text-left rounded-xl p-3 ${
                      selectedDoctor?.id === doctor.id ? "active" : ""
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{doctor.name}</p>
                    <p className="text-[11px] text-primary-600 dark:text-primary-400 truncate">{doctor.specialty}</p>
                  </button>
                ))}
              </div>
            </div>

            {selectedDoctor && (
              <div className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-primary-50/85 dark:bg-primary-500/15 border border-primary-200/70 dark:border-primary-500/30 mb-4">
                <Stethoscope size={16} className="text-primary-600 dark:text-primary-300 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-primary-900 dark:text-primary-100">
                    {selectedDoctor.name} · {selectedDoctor.specialty}
                  </p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
              <select
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                className="aura-input px-3.5 py-2.5 text-sm rounded-xl sm:col-span-2"
              >
                <option value="">Select Patient...</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.mrn ? `(${p.mrn})` : ""}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={appointmentDate}
                onChange={(e) => setAppointmentDate(e.target.value)}
                className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
              />
              <input
                type="time"
                value={appointmentTime}
                onChange={(e) => setAppointmentTime(e.target.value)}
                className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
              />
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason / Symptoms"
                className="aura-input px-3.5 py-2.5 text-sm rounded-xl placeholder:text-slate-400 sm:col-span-2"
              />
            </div>

            {symptomSuggestion && (
              <div className="p-3 rounded-xl bg-primary-50/80 dark:bg-primary-500/15 border border-primary-200/70 dark:border-primary-500/30 mb-4 text-xs">
                <p className="font-semibold text-primary-900 dark:text-primary-100">
                  Triage Suggestion: <span className="font-normal">{symptomSuggestion.doctor}</span>
                </p>
                <p className="text-primary-700 dark:text-primary-300 mt-0.5">{symptomSuggestion.advice}</p>
              </div>
            )}

            <div className="flex gap-3">
              <ActionButton
                icon={() => null}
                label={rescheduleTarget ? "Confirm Reschedule" : "Book Appointment"}
                primary
                onClick={handleBooking}
                disabled={bookMutation.isPending || rescheduleMutation.isPending}
              />
              {rescheduleTarget && (
                <ActionButton
                  icon={() => null}
                  label="Cancel Edit"
                  variant="ghost"
                  onClick={() => setRescheduleTarget(null)}
                />
              )}
            </div>
          </div>
        )}

        <div className="frost-panel rounded-2xl p-6">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-slate-500" />
            Appointment History
          </h3>
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <div className="flex-1">
              <SearchInput value={historySearch} onChange={setHistorySearch} placeholder="Search by patient, ref, doctor..." />
            </div>
            <select value={historyStatus} onChange={(e) => setHistoryStatus(e.target.value)} className="aura-input px-3.5 py-2.5 text-sm rounded-xl">
              <option value="All">All</option>
              <option value="scheduled">Scheduled</option>
              <option value="confirmed">Confirmed</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <DataTable
            columns={[
              { key: "token", label: "Ref", render: (r) => <span className="font-mono text-primary-600 dark:text-primary-400 font-semibold text-xs">{r.token}</span> },
              { key: "patient", label: "Patient" },
              { key: "doctor", label: "Doctor" },
              { key: "date", label: "Date" },
              { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
            ]}
            data={filteredHistory}
            emptyMessage="No appointment history found."
          />
        </div>
      </div>

      <div className="mt-6">
        <AnnouncementsPanel darkMode={darkMode} />
      </div>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={`Cancel Appointment ${cancelTarget?.token || ""}?`}
        description={`Cancel appointment for ${cancelTarget?.patient || "this patient"} with ${cancelTarget?.doctor || "the doctor"}?`}
        confirmLabel="Cancel Appointment"
        isBusy={cancelMutation.isPending}
        onCancel={() => setCancelTarget(null)}
        onConfirm={async () => {
          const target = cancelTarget;
          setCancelTarget(null);
          if (target) await handleCancelAppointment(target);
        }}
      />
    </div>
  );
}
