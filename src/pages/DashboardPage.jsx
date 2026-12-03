import { useState, useEffect, useMemo } from "react";
import {
  Activity,
  BedDouble,
  Calendar,
  CreditCard,
  FlaskConical,
  Pill,
  ScanLine,
  Siren,
  Stethoscope,
  TrendingUp,
  UserPlus,
  Users,
  Zap,
} from "lucide-react";
import { DOCTORS } from "../data/doctors";
import { generateToken } from "../utils/tokenGenerator";
import { getSymptomSuggestion } from "../utils/symptomSuggestion";
import LiveClock from "../components/LiveClock";
import AnnouncementsPanel from "../components/AnnouncementsPanel";
import { StatusBadge, ActionButton, SearchInput, DataTable } from "../components/ui";
import KPICard from "../components/dashboard/KPICard";
import Widget from "../components/dashboard/Widget";
import CriticalAlerts from "../components/dashboard/CriticalAlerts";
import SystemHealthPanel from "../components/dashboard/SystemHealthPanel";
import { SkeletonKPI, SkeletonWidget, SkeletonTable } from "../components/dashboard/SkeletonLoader";
import { fetchPatients } from "../api/patients";
import { mapApiPatient } from "./PatientsPage";

const emptyForm = { patient: "", age: "", phone: "", symptoms: "", date: "", time: "" };

const activityFeed = [
  { id: 1, user: "Dr. Arjun Raza", action: "completed a consultation", target: "Patient Ravi", time: "2 min ago", type: "consultation" },
  { id: 2, user: "Nurse Priya", action: "admitted", target: "Patient Sunita", time: "8 min ago", type: "admission" },
  { id: 3, user: "Lab Report", action: "results available for", target: "Patient Aman", time: "15 min ago", type: "lab" },
  { id: 4, user: "Reception", action: "booked appointment for", target: "Dr. Sharma", time: "22 min ago", type: "appointment" },
  { id: 5, user: "Pharmacy", action: "dispensed medicine to", target: "Patient Neha", time: "35 min ago", type: "pharmacy" },
  { id: 6, user: "Dr. Vikram", action: "requested MRI for", target: "Patient Meera", time: "1h ago", type: "lab" },
];

function HealthScore({ value, label }) {
  const color = value >= 90 ? "text-emerald-600 dark:text-emerald-400" : value >= 70 ? "text-amber-600 dark:text-amber-400" : "text-rose-600 dark:text-rose-400";
  return (
    <div className="flex items-center gap-3 frost-panel rounded-2xl px-4 py-2.5">
      <div className="relative w-12 h-12">
        <svg viewBox="0 0 36 36" className="w-12 h-12 -rotate-90">
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" className="text-slate-200 dark:text-slate-700" strokeWidth="2.5" />
          <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray={`${value}, 100`} strokeLinecap="round" className={color} />
        </svg>
        <span className={`absolute inset-0 flex items-center justify-center text-xs font-bold tabular-nums ${color}`}>{value}%</span>
      </div>
      <div>
        <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{label}</p>
        <p className="text-[10px] text-slate-500 dark:text-slate-400">Operations index</p>
      </div>
    </div>
  );
}

function InlineAreaChart({ data, color = "#2589ff", height = 80 }) {
  if (!data || data.length === 0) {
    return <div className="flex items-center justify-center h-20 text-xs text-slate-400">No data available</div>;
  }
  const values = data.map((d) => d.value);
  const labels = data.map((d) => d.label);
  const maxVal = Math.max(...values, 1);
  const w = 500, h = height, padT = 4, padB = 4;
  const xScale = (i) => (i / (data.length - 1)) * (w - 40) + 20;
  const yScale = (v) => h - padB - (v / maxVal) * (h - padT - padB);
  const pts = values.map((v, i) => `${xScale(i)},${yScale(v)}`).join(" ");
  const fillPts = `${xScale(0)},${h - padB} ${pts} ${xScale(data.length - 1)},${h - padB}`;
  const gradId = `areaFill-${color.replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" preserveAspectRatio="none">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.24" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[...new Set([0, Math.round(maxVal / 2), maxVal])].map((v, i) => (
          <line key={`grid-${i}-${v}`} x1={20} y1={yScale(v)} x2={w - 20} y2={yScale(v)} stroke="currentColor" className="text-slate-200/80 dark:text-slate-700/60" strokeWidth="0.6" />
        ))}
        <polygon points={fillPts} fill={`url(#${gradId})`} />
        <polyline points={pts} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
        {values.map((v, i) => (
          <circle key={i} cx={xScale(i)} cy={yScale(v)} r="2.6" fill="white" stroke={color} strokeWidth="2" />
        ))}
      </svg>
      <div className="flex justify-between px-1 mt-1">
        {labels.map((l, i) => <span key={`${l}-${i}`} className="text-[10px] text-slate-400 tabular-nums">{l}</span>)}
      </div>
    </div>
  );
}

function InlineBarChart({ data, color = "#2589ff", height = 80 }) {
  if (!data || data.length === 0) {
    return <div className="flex items-center justify-center h-20 text-xs text-slate-400">No data available</div>;
  }
  const maxVal = Math.max(...data.map((d) => d.value), 1);
  return (
    <div>
      <svg viewBox={`0 0 ${data.length * 60} ${height}`} className="w-full" preserveAspectRatio="none">
        {data.map((d, i) => {
          const barH = (d.value / maxVal) * (height - 16);
          const x = i * 60 + 8;
          const w = 44;
          return (
            <g key={d.label}>
              <rect x={x} y={height - 12 - barH} width={w} height={barH} rx="6" fill={d.color || color} opacity="0.88" />
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between px-1 mt-1">
        {data.map((d) => (
          <div key={d.label} className="text-center" style={{ width: `${100 / data.length}%` }}>
            <p className="text-[10px] font-semibold text-slate-700 dark:text-slate-200 tabular-nums">{d.display || d.value}</p>
            <p className="text-[9px] text-slate-400 truncate">{d.label}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function DashboardPage({
  darkMode, userRole, appointments, setAppointments, addToast, preselectedDoctor, clearPreselectedDoctor,
}) {
  const [formData, setFormData] = useState(emptyForm);
  const [selectedDoctor, setSelectedDoctor] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [doctorSearch, setDoctorSearch] = useState("");
  const [specialization, setSpecialization] = useState("All");
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("All");
  const [patients, setPatients] = useState([]);
  const [patientsUnavailable, setPatientsUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let activeController = null;

    const loadLivePatients = async () => {
      if (activeController) activeController.abort();
      const controller = new AbortController();
      activeController = controller;
      try {
        const res = await fetchPatients({ limit: 50 }, { signal: controller.signal });
        if (!active || controller.signal.aborted) return;
        if (res?.success && Array.isArray(res.data)) {
          setPatients(res.data.map(mapApiPatient));
          setPatientsUnavailable(false);
        } else {
          setPatients([]);
          setPatientsUnavailable(true);
        }
      } catch (err) {
        if (!active || err?.name === "AbortError" || controller.signal.aborted) return;
        setPatients([]);
        setPatientsUnavailable(true);
      } finally {
        if (active && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadLivePatients();
    const handler = () => loadLivePatients();
    window.addEventListener("patientsUpdated", handler);
    return () => {
      active = false;
      if (activeController) activeController.abort();
      window.removeEventListener("patientsUpdated", handler);
    };
  }, []);

  useEffect(() => {
    if (preselectedDoctor) {
      setSelectedDoctor(preselectedDoctor);
      clearPreselectedDoctor?.();
    }
  }, [preselectedDoctor, clearPreselectedDoctor]);

  const updateForm = (field, value) => setFormData((prev) => ({ ...prev, [field]: value }));
  const resetForm = () => { setFormData(emptyForm); setSelectedDoctor(null); setEditingId(null); };

  const validateForm = () => {
    if (!selectedDoctor) return "Please select a doctor.";
    if (selectedDoctor.status === "Unavailable") return `${selectedDoctor.name} is unavailable.`;
    if (!formData.patient.trim()) return "Please enter patient name.";
    if (!formData.age || Number(formData.age) < 1 || Number(formData.age) > 120) return "Age must be between 1 and 120.";
    if (!formData.phone.trim()) return "Please enter phone number.";
    if (!/^\d{10}$/.test(formData.phone.trim())) return "Phone number must be exactly 10 digits.";
    if (!formData.symptoms.trim()) return "Please enter symptoms.";
    if (!formData.date) return "Please select date.";
    if (!formData.time) return "Please select time.";
    if (new Date(`${formData.date} ${formData.time}`) < new Date()) return "Appointment must be in the future.";
    return null;
  };

  const handleBooking = () => {
    const error = validateForm();
    if (error) { addToast("Check details", error, "error"); return; }
    const duplicate = appointments.some((item) => item.id !== editingId && item.doctor.toLowerCase() === selectedDoctor.name.toLowerCase() && item.date === formData.date && item.time === formData.time);
    if (duplicate) { addToast("Duplicate booking", "This slot is already booked for this doctor.", "error"); return; }
    if (editingId) {
      setAppointments((prev) => prev.map((item) => item.id === editingId ? { ...item, patient: formData.patient.trim(), age: Number(formData.age), phone: formData.phone.trim(), symptoms: formData.symptoms.trim(), date: formData.date, time: formData.time, doctor: selectedDoctor.name, spec: selectedDoctor.spec } : item));
      addToast("Appointment updated", "Changes saved successfully.", "success"); resetForm(); return;
    }
    const token = generateToken();
    const newAppointment = { id: `${Date.now()}-${Math.random()}`, token, patient: formData.patient.trim(), age: Number(formData.age), phone: formData.phone.trim(), symptoms: formData.symptoms.trim(), date: formData.date, time: formData.time, doctor: selectedDoctor.name, spec: selectedDoctor.spec, status: "Pending", bookedAt: new Date().toISOString() };
    setAppointments((prev) => [newAppointment, ...prev]);
    addToast("Appointment booked", `Token: ${token}`, "success");
    resetForm();
  };

  const startEdit = (appt) => {
    const doctor = DOCTORS.find((d) => d.name === appt.doctor);
    setEditingId(appt.id); setSelectedDoctor(doctor || DOCTORS[0]);
    setFormData({ patient: appt.patient, age: appt.age, phone: appt.phone || "", symptoms: appt.symptoms, date: appt.date, time: appt.time });
    window.scrollTo({ top: 0, behavior: "smooth" });
    addToast("Edit mode active", appt.token, "info");
  };

  const deleteAppointment = (id) => { setAppointments((prev) => prev.filter((a) => a.id !== id)); addToast("Deleted", "Appointment removed.", "info"); };
  const updateStatus = (id, status) => { setAppointments((prev) => prev.map((a) => a.id === id ? { ...a, status } : a)); addToast("Status updated", `Marked as ${status}.`, "success"); };
  const clearAll = () => { if (!window.confirm("Clear all appointments?")) return; setAppointments([]); addToast("Cleared", "All appointments removed.", "info"); };

  const specializations = useMemo(() => ["All", ...new Set(DOCTORS.map((d) => d.spec))], []);
  const filteredDoctors = DOCTORS.filter((d) => {
    const q = doctorSearch.toLowerCase();
    return (d.name.toLowerCase().includes(q) || d.spec.toLowerCase().includes(q)) && (specialization === "All" || d.spec === specialization);
  });

  const pendingCount = appointments.filter((a) => a.status === "Pending").length;
  const confirmedCount = appointments.filter((a) => a.status === "Confirmed").length;
  const completedCount = appointments.filter((a) => a.status === "Completed").length;
  const todayPatients = patients.filter((p) => p.registeredDate === new Date().toISOString().split("T")[0]).length;
  const totalPatients = patients.length;

  const filteredHistory = appointments.filter((a) => {
    const q = historySearch.toLowerCase();
    return (a.patient.toLowerCase().includes(q) || a.token.toLowerCase().includes(q) || a.doctor.toLowerCase().includes(q) || a.symptoms.toLowerCase().includes(q)) && (historyStatus === "All" || a.status === historyStatus);
  });

  const symptomSuggestion = getSymptomSuggestion(formData.symptoms);
  const isPatient = userRole === "Patient";

  const weeklyTrend = useMemo(() => {
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const counts = [0, 0, 0, 0, 0, 0, 0];
    appointments.forEach((a) => {
      try { const d = new Date(a.date); counts[d.getDay()]++; } catch {}
    });
    return dayNames.map((name, i) => ({ day: name, count: counts[i], value: counts[i], label: name }));
  }, [appointments]);

  const revenueData = useMemo(() => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    try {
      const bills = JSON.parse(localStorage.getItem("billing_invoices") || "[]");
      const monthly = {};
      bills.forEach((b) => {
        const d = new Date(b.date || b.createdAt || Date.now());
        if (!Number.isNaN(d.getTime())) {
          const key = months[d.getMonth()];
          monthly[key] = (monthly[key] || 0) + Number(b.total || b.amount || 0);
        }
      });
      const currentMonthIdx = Math.max(5, new Date().getMonth());
      const m = months.slice(0, currentMonthIdx + 1);
      return m.map((name) => ({ label: name, value: monthly[name] || 0 }));
    } catch {
      return months.slice(0, 6).map((name) => ({ label: name, value: 0 }));
    }
  }, []);

  const admitsData = useMemo(() => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
    const byMonth = months.map((label) => ({ label, admits: 0, discharges: 0 }));
    patients.forEach((p) => {
      if (!p.registeredDate) return;
      const d = new Date(p.registeredDate);
      if (Number.isNaN(d.getTime())) return;
      const idx = d.getMonth();
      if (idx >= 0 && idx < byMonth.length) {
        if (p.status === "Discharged") byMonth[idx].discharges += 1;
        else byMonth[idx].admits += 1;
      }
    });
    return byMonth;
  }, [patients]);

  const deptData = useMemo(() => {
    const specs = [...new Set(DOCTORS.map((d) => d.spec))];
    const colors = ["#2589ff", "#10b981", "#0ea5e9", "#f59e0b", "#3b82f6", "#64748b"];
    return specs.slice(0, 6).map((s) => ({
      label: s.split(" ")[0],
      value: DOCTORS.filter((d) => d.spec === s).length,
      display: `${DOCTORS.filter((d) => d.spec === s).length} Dr`,
      color: colors[specs.indexOf(s) % colors.length],
    }));
  }, []);

  const billingSummary = useMemo(() => {
    try {
      const bills = JSON.parse(localStorage.getItem("billing_invoices") || "[]");
      const total = bills.reduce((s, b) => s + Number(b.total || b.amount || 0), 0);
      const paid = bills.filter((b) => b.status === "Paid" || b.paymentStatus === "Paid").reduce((s, b) => s + Number(b.total || b.amount || 0), 0);
      return { count: bills.length, total, paid, pending: total - paid };
    } catch { return { count: 0, total: 0, paid: 0, pending: 0 }; }
  }, []);

  const pharmacySummary = useMemo(() => {
    try {
      const meds = JSON.parse(localStorage.getItem("medicines") || "[]");
      const lowStock = meds.filter((m) => Number(m.stock || m.quantity || 0) <= 10);
      return { total: meds.length, lowStock: lowStock.length };
    } catch { return { total: 0, lowStock: 0 }; }
  }, []);

  const labSummary = useMemo(() => {
    try {
      const reports = JSON.parse(localStorage.getItem("lab_reports") || "[]");
      const pending = reports.filter((r) => r.status === "Pending" || r.status === "In Progress").length;
      return { total: reports.length, pending };
    } catch { return { total: 0, pending: 0 }; }
  }, []);

  const kpiCards = [
    { label: "Revenue", value: billingSummary.total, icon: <CreditCard size={18} />, color: "emerald", format: (v) => `₹${(v || 0).toLocaleString("en-IN")}`, trend: 0, trendLabel: "recorded invoices" },
    { label: "Today's Patients", value: todayPatients, icon: <Users size={18} />, color: "primary", sub: patientsUnavailable ? "Patient API offline" : `${patients.length} total registered`, trend: totalPatients > 0 ? Math.round((todayPatients / totalPatients) * 100) : 0 },
    { label: "Doctors On Duty", value: DOCTORS.filter((d) => d.status === "Available").length, icon: <Stethoscope size={18} />, color: "cyan", sub: `${DOCTORS.length} total`, trend: Math.round((DOCTORS.filter((d) => d.status === "Available").length / DOCTORS.length) * 100) },
    { label: "Bed Occupancy", value: "76%", icon: <BedDouble size={18} />, color: "amber", sub: "50 / 140 beds filled", trend: -5 },
    { label: "Appointments", value: appointments.length, icon: <Calendar size={18} />, color: "blue", sub: `${confirmedCount} confirmed, ${pendingCount} pending`, trend: pendingCount > 0 ? 15 : 0 },
    { label: "Emergency Cases", value: patients.filter((p) => p.priority === "Emergency").length, icon: <Siren size={18} />, color: "rose", sub: "Immediate attention", trend: 0 },
  ];

  const appointmentColumns = [
    { key: "token", label: "Token", render: (r) => <span className="font-mono text-primary-600 dark:text-primary-400 font-semibold">{r.token}</span> },
    { key: "patient", label: "Patient" },
    { key: "doctor", label: "Doctor" },
    { key: "date", label: "Date" },
    { key: "time", label: "Time" },
    { key: "symptoms", label: "Symptoms" },
    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} />, badge: true },
  ];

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
              {userRole} · Real-time clinical command center
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <HealthScore value={98} label="Hospital Health" />
          <LiveClock darkMode={darkMode} />
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 mb-7">
        {kpiCards.map((kpi) => <KPICard key={kpi.label} {...kpi} />)}
      </div>

      {/* Analytics Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <Widget title="Revenue Analytics" icon={<TrendingUp size={16} className="text-emerald-500" />} className="lg:col-span-1">
          <InlineAreaChart data={revenueData} color="#10b981" height={90} />
          <div className="flex justify-between mt-3 pt-3 border-t border-slate-200/60 dark:border-slate-700/60 text-xs tabular-nums">
            <span className="text-slate-500 dark:text-slate-400">Total: <strong className="text-slate-800 dark:text-white">₹{(billingSummary.total || 0).toLocaleString("en-IN")}</strong></span>
            <span className="text-slate-500 dark:text-slate-400">Paid: <strong className="text-emerald-600 dark:text-emerald-400">₹{(billingSummary.paid || 0).toLocaleString("en-IN")}</strong></span>
            <span className="text-slate-500 dark:text-slate-400">Pending: <strong className="text-amber-600 dark:text-amber-400">₹{(billingSummary.pending || 0).toLocaleString("en-IN")}</strong></span>
          </div>
        </Widget>

        <Widget title="Admissions vs Discharges" icon={<Activity size={16} className="text-primary-500" />} className="lg:col-span-1">
          <div className="space-y-3">
            {admitsData.slice(0, 6).map((m) => (
              <div key={m.label} className="flex items-center gap-3">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 w-8">{m.label}</span>
                <div className="flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 bg-primary-100/80 dark:bg-primary-500/15 rounded-full h-2 overflow-hidden">
                      <div className="bg-primary-500 h-2 rounded-full transition-all" style={{ width: `${(m.admits / Math.max(...admitsData.map((x) => x.admits), 1)) * 100}%` }} />
                    </div>
                    <span className="text-[10px] text-primary-600 dark:text-primary-400 font-semibold tabular-nums w-5 text-right">{m.admits}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 bg-emerald-100/80 dark:bg-emerald-500/15 rounded-full h-2 overflow-hidden">
                      <div className="bg-emerald-500 h-2 rounded-full transition-all" style={{ width: `${(m.discharges / Math.max(...admitsData.map((x) => x.discharges), 1)) * 100}%` }} />
                    </div>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums w-5 text-right">{m.discharges}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Widget>

        <Widget title="Department Coverage" icon={<Stethoscope size={16} className="text-primary-500" />} className="lg:col-span-1">
          <InlineBarChart data={deptData} height={90} />
        </Widget>
      </div>

      {/* Alerts + Live Patients + Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <div className="lg:col-span-1"><CriticalAlerts patients={patients} appointments={appointments} /></div>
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

      {/* Departmental Operational Snapshots */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mb-7">
        <Widget title="Billing Summary" icon={<CreditCard size={15} className="text-primary-500" />}>
          {billingSummary.count === 0 ? (
            <div className="text-center py-5"><p className="text-xs text-slate-400">No invoices yet</p></div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Total Invoices</span><span className="text-sm font-bold text-slate-800 dark:text-white">{billingSummary.count}</span></div>
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Paid</span><span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">₹{(billingSummary.paid || 0).toLocaleString("en-IN")}</span></div>
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Pending</span><span className="text-sm font-bold text-amber-600 dark:text-amber-400">₹{(billingSummary.pending || 0).toLocaleString("en-IN")}</span></div>
            </div>
          )}
        </Widget>

        <Widget title="Medicine Stock" icon={<Pill size={15} className="text-primary-500" />}>
          {pharmacySummary.total === 0 ? (
            <div className="text-center py-5"><p className="text-xs text-slate-400">No medicines recorded</p></div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Total Medicines</span><span className="text-sm font-bold text-slate-800 dark:text-white">{pharmacySummary.total}</span></div>
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Low Stock Items</span><span className={`text-sm font-bold ${pharmacySummary.lowStock > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>{pharmacySummary.lowStock}</span></div>
            </div>
          )}
        </Widget>

        <Widget title="Lab Reports" icon={<FlaskConical size={15} className="text-primary-500" />}>
          {labSummary.total === 0 ? (
            <div className="text-center py-5"><p className="text-xs text-slate-400">No lab reports yet</p></div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Total Reports</span><span className="text-sm font-bold text-slate-800 dark:text-white">{labSummary.total}</span></div>
              <div className="flex justify-between items-center"><span className="text-xs text-slate-500 dark:text-slate-400">Pending</span><span className={`text-sm font-bold ${labSummary.pending > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>{labSummary.pending}</span></div>
            </div>
          )}
        </Widget>

        <Widget title="Bed Capacity" icon={<BedDouble size={15} className="text-primary-500" />}>
          <div className="space-y-3 tabular-nums">
            <div>
              <div className="flex justify-between text-xs mb-1"><span className="text-slate-500 dark:text-slate-400">General</span><span className="font-semibold text-slate-800 dark:text-slate-100">42 / 120</span></div>
              <div className="bg-slate-200/70 dark:bg-slate-700/60 rounded-full h-2 overflow-hidden"><div className="bg-primary-500 h-2 rounded-full" style={{ width: "35%" }} /></div>
            </div>
            <div>
              <div className="flex justify-between text-xs mb-1"><span className="text-slate-500 dark:text-slate-400">ICU</span><span className="font-semibold text-slate-800 dark:text-slate-100">8 / 20</span></div>
              <div className="bg-slate-200/70 dark:bg-slate-700/60 rounded-full h-2 overflow-hidden"><div className="bg-rose-500 h-2 rounded-full" style={{ width: "40%" }} /></div>
            </div>
          </div>
        </Widget>
      </div>

      {/* Activity Feed & Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <div className="lg:col-span-2">
          <Widget title="Recent Activity" icon={<Zap size={15} className="text-primary-500" />}>
            <div className="relative pl-6 space-y-0">
              {activityFeed.map((item, i) => (
                <div key={item.id} className="relative pb-4 last:pb-0">
                  {i < activityFeed.length - 1 && <div className="absolute left-[4px] top-3 bottom-0 w-px bg-slate-200 dark:bg-slate-700" />}
                  <div className="absolute left-0 top-1.5 w-2.5 h-2.5 rounded-full border-2 border-primary-500 bg-white dark:bg-slate-900" />
                  <div className="text-sm">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">{item.user}</span>{" "}
                    <span className="text-slate-500 dark:text-slate-400">{item.action}</span>{" "}
                    <span className="font-medium text-slate-700 dark:text-slate-200">{item.target}</span>
                    <div className="text-[11px] text-slate-400 mt-0.5">{item.time}</div>
                  </div>
                </div>
              ))}
            </div>
          </Widget>
        </div>

        <Widget title="Quick Actions" icon={<Zap size={15} className="text-primary-500" />}>
          <div className="flex flex-col gap-2">
            <ActionButton icon={(props) => <Calendar {...props} />} label="Book Appointment" primary onClick={() => document.getElementById("booking-section")?.scrollIntoView({ behavior: "smooth" })} className="w-full justify-start" />
            <ActionButton icon={(props) => <ScanLine {...props} />} label="Prescription OCR" onClick={() => { const e = new CustomEvent("navigate", { detail: "Prescription OCR" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <Stethoscope {...props} />} label="Clinical AI" onClick={() => { const e = new CustomEvent("navigate", { detail: "Clinical AI" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <UserPlus {...props} />} label="Register Patient" onClick={() => { const e = new CustomEvent("navigate", { detail: "Patients" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <Pill {...props} />} label="Pharmacy" onClick={() => { const e = new CustomEvent("navigate", { detail: "Pharmacy" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <FlaskConical {...props} />} label="Laboratory" onClick={() => { const e = new CustomEvent("navigate", { detail: "Laboratory" }); window.dispatchEvent(e); }} className="w-full justify-start" />
            <ActionButton icon={(props) => <CreditCard {...props} />} label="Billing" onClick={() => { const e = new CustomEvent("navigate", { detail: "Billing" }); window.dispatchEvent(e); }} className="w-full justify-start" />
          </div>
        </Widget>
      </div>

      {/* Appointment Queue & Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-7">
        <div className="lg:col-span-2">
          <Widget
            title="Appointment Queue"
            icon={<Calendar size={15} className="text-primary-500" />}
            actions={
              appointments.length > 0 && (
                <button type="button" onClick={clearAll} className="text-xs font-semibold text-rose-500 hover:text-rose-700 transition-colors">
                  Clear All
                </button>
              )
            }
          >
            <DataTable
              columns={appointmentColumns}
              data={appointments}
              emptyMessage="No appointments booked yet."
              actions={(row) => (
                <div className="flex gap-1">
                  {["Pending", "Confirmed", "Completed"].map((s) => (
                    <button key={s} type="button" onClick={() => updateStatus(row.id, s)} className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-primary-50 hover:text-primary-700 transition-colors">{s}</button>
                  ))}
                  <button type="button" onClick={() => startEdit(row)} className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-amber-50 hover:text-amber-700">Edit</button>
                  <button type="button" onClick={() => deleteAppointment(row.id)} className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700">Del</button>
                </div>
              )}
            />
          </Widget>
        </div>

        <div className="lg:col-span-1 space-y-5">
          <Widget title="Appointment Summary" icon={<TrendingUp size={15} className="text-primary-500" />}>
            <div className="grid grid-cols-3 gap-2.5 tabular-nums">
              {[
                { label: "Pending", value: pendingCount, color: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" },
                { label: "Confirmed", value: confirmedCount, color: "bg-primary-500", text: "text-primary-600 dark:text-primary-400" },
                { label: "Completed", value: completedCount, color: "bg-emerald-500", text: "text-emerald-600 dark:text-emerald-400" },
              ].map((s) => (
                <div key={s.label} className="text-center p-3 rounded-xl bg-white/70 dark:bg-slate-900/50 border border-slate-200/50 dark:border-slate-700/50">
                  <div className={`w-2.5 h-2.5 rounded-full ${s.color} mx-auto mb-2`} />
                  <p className={`text-lg font-bold ${s.text}`}>{s.value}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 pt-3 border-t border-slate-200/60 dark:border-slate-700/60">
              <InlineAreaChart data={weeklyTrend} color="#2589ff" height={54} />
            </div>
          </Widget>
        </div>
      </div>

      {/* Booking & History Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-7" id="booking-section">
        {!isPatient && (
          <div className="frost-panel rounded-2xl p-6">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-5 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-primary-500" />
              Book Appointment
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
                    <p className="text-[11px] text-primary-600 dark:text-primary-400 truncate">{doctor.spec}</p>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className={`inline-block w-1.5 h-1.5 rounded-full ${doctor.status === "Available" ? "bg-emerald-500" : "bg-rose-500"}`} />
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">{doctor.status}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {selectedDoctor && (
              <div className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-primary-50/85 dark:bg-primary-500/15 border border-primary-200/70 dark:border-primary-500/30 mb-4">
                <Stethoscope size={16} className="text-primary-600 dark:text-primary-300 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-primary-900 dark:text-primary-100">{selectedDoctor.name} · {selectedDoctor.spec}</p>
                  <p className="text-[11px] text-primary-600 dark:text-primary-300">★ {selectedDoctor.rating}/5 · {selectedDoctor.exp}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
              {["patient", "age", "phone", "symptoms"].map((f) => (
                <input
                  key={f}
                  type={f === "age" ? "number" : "text"}
                  value={formData[f]}
                  onChange={(e) => updateForm(f, e.target.value)}
                  placeholder={f.charAt(0).toUpperCase() + f.slice(1)}
                  className="aura-input px-3.5 py-2.5 text-sm rounded-xl placeholder:text-slate-400"
                />
              ))}
              <input type="date" value={formData.date} onChange={(e) => updateForm("date", e.target.value)} className="aura-input px-3.5 py-2.5 text-sm rounded-xl" />
              <input type="time" value={formData.time} onChange={(e) => updateForm("time", e.target.value)} className="aura-input px-3.5 py-2.5 text-sm rounded-xl" />
            </div>

            {symptomSuggestion && (
              <div className="p-3 rounded-xl bg-primary-50/80 dark:bg-primary-500/15 border border-primary-200/70 dark:border-primary-500/30 mb-4 text-xs">
                <p className="font-semibold text-primary-900 dark:text-primary-100">Triage Suggestion: <span className="font-normal">{symptomSuggestion.doctor}</span></p>
                <p className="text-primary-700 dark:text-primary-300 mt-0.5">{symptomSuggestion.advice}</p>
              </div>
            )}

            <div className="flex gap-3">
              <ActionButton icon={() => null} label={editingId ? "Update" : "Book Appointment"} primary onClick={handleBooking} />
              <ActionButton icon={() => null} label="Cancel" variant="ghost" onClick={resetForm} />
            </div>
          </div>
        )}

        <div className="frost-panel rounded-2xl p-6">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-slate-500" />
            Patient History
          </h3>
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <div className="flex-1">
              <SearchInput value={historySearch} onChange={setHistorySearch} placeholder="Search by patient, token, doctor..." />
            </div>
            <select value={historyStatus} onChange={(e) => setHistoryStatus(e.target.value)} className="aura-input px-3.5 py-2.5 text-sm rounded-xl">
              <option value="All">All</option>
              <option value="Pending">Pending</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Completed">Completed</option>
            </select>
          </div>
          <DataTable
            columns={[
              { key: "token", label: "Token", render: (r) => <span className="font-mono text-primary-600 dark:text-primary-400 font-semibold text-xs">{r.token}</span> },
              { key: "patient", label: "Patient" },
              { key: "doctor", label: "Doctor" },
              { key: "date", label: "Date" },
              { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
            ]}
            data={filteredHistory}
            emptyMessage="No patient history found."
          />
        </div>
      </div>

      <div className="mt-6">
        <AnnouncementsPanel darkMode={darkMode} />
      </div>
    </div>
  );
}
