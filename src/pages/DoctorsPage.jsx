import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Stethoscope,
  Download,
  ArrowRight,
  Search,
  Calendar,
  Clock,
  AlertCircle,
  RefreshCw,
  Info,
} from "lucide-react";
import {
  PageHeader,
  SearchInput,
  StatusBadge,
  ActionButton,
} from "../components/ui/index";
import { fetchDoctors, fetchSpecialties } from "../api/doctors";

function getErrorMessage(err) {
  if (!err) return "Unable to load doctors directory.";
  if (err.status === 401) return "Session expired or unauthorized. Please sign in again.";
  if (err.status === 403) return "Access denied. You do not have permission to view doctors in this hospital.";
  return err.data?.error?.message || err.data?.message || err.message || "Unable to load doctors directory.";
}

export default function DoctorsPage({ setPage, setSelectedDoctorFromPage }) {
  const [search, setSearch] = useState("");
  const [specFilter, setSpecFilter] = useState("All");

  const {
    data: specialtiesData = [],
  } = useQuery({
    queryKey: ["doctor-specialties"],
    queryFn: fetchSpecialties,
    staleTime: 60_000,
  });

  const {
    data: doctors = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["doctors", { specialty: specFilter !== "All" ? specFilter : undefined, name: search.trim() || undefined }],
    queryFn: () =>
      fetchDoctors({
        ...(specFilter !== "All" ? { specialty: specFilter } : {}),
        ...(search.trim() ? { name: search.trim() } : {}),
      }),
    staleTime: 30_000,
  });

  const specialties = useMemo(() => {
    const merged = new Set(["All"]);
    specialtiesData.forEach((s) => s && merged.add(s));
    doctors.forEach((d) => d.specialty && merged.add(d.specialty));
    return Array.from(merged);
  }, [specialtiesData, doctors]);

  const handleBookAppointment = (doctor) => {
    if (setSelectedDoctorFromPage) {
      setSelectedDoctorFromPage({
        ...doctor,
        spec: doctor.specialty || "General Medicine",
      });
    }
    if (setPage) setPage("Dashboard");
  };

  const handleExportDirectory = () => {
    const headers = ["ID", "Name", "Specialty", "Department", "Available Days", "Time Slots"];
    const rows = doctors.map((d) => [
      d.id,
      d.name || "",
      d.specialty || "",
      d.department || "",
      Array.isArray(d.availableDays) ? d.availableDays.join(" | ") : "",
      Array.isArray(d.slots) ? d.slots.join(" | ") : "",
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "doctors-directory.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Doctors & Specialists Directory"
        subtitle="Browse active specialists in your hospital and book patient appointments"
        icon={<Stethoscope size={20} />}
        actions={
          <ActionButton
            icon={() => <Download size={15} />}
            label="Export CSV"
            onClick={handleExportDirectory}
            disabled={doctors.length === 0}
          />
        }
      />

      <div className="mb-5 rounded-2xl border border-sky-200/80 dark:border-sky-500/30 bg-sky-50/70 dark:bg-sky-900/20 px-4 py-3 flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200">
        <Info size={16} className="shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
        <span>
          Read-only directory backed by <code className="font-mono">/api/doctors</code>. Creating, editing, or removing doctor profiles is not currently supported by the backend API.
        </span>
      </div>

      {/* Filters */}
      <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search doctors by name..."
          />
        </div>
        <select
          value={specFilter}
          onChange={(e) => setSpecFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          {specialties.map((s) => (
            <option key={s} value={s}>
              {s === "All" ? "All Specialties" : s}
            </option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <div className="frost-panel rounded-2xl py-14 text-center text-slate-500 dark:text-slate-400">
          Loading hospital specialists...
        </div>
      ) : isError ? (
        <div className="frost-panel rounded-2xl p-6 text-center">
          <AlertCircle size={28} className="mx-auto text-rose-500 mb-2" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Unable to load doctors directory
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
            {getErrorMessage(error)}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-primary-600 text-white hover:bg-primary-700"
          >
            <RefreshCw size={13} />
            Retry
          </button>
        </div>
      ) : doctors.length === 0 ? (
        <div className="frost-panel rounded-2xl text-center py-16 px-6">
          <Search size={30} className="mx-auto text-slate-400 mb-3" />
          <p className="text-slate-700 dark:text-slate-200 font-semibold">
            No doctors match your search
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Try clearing your filters or searching another specialty.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {doctors.map((doctor) => {
            const daysCount = Array.isArray(doctor.availableDays) ? doctor.availableDays.length : 0;
            const slotsCount = Array.isArray(doctor.slots) ? doctor.slots.length : 0;
            return (
              <div
                key={doctor.id}
                className="frost-panel frost-panel-interactive rounded-2xl p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start gap-3.5 mb-4">
                    <div className="w-12 h-12 rounded-2xl flex items-center justify-center text-lg font-bold text-white shrink-0 shadow-md bg-gradient-to-br from-[#5daeff] to-[#2589ff] shadow-primary-500/25">
                      {doctor.name?.replace(/^Dr\.?\s+/i, "").charAt(0) || "?"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-slate-900 dark:text-white text-base leading-tight truncate">
                        {doctor.name}
                      </h3>
                      <p className="text-xs text-primary-600 dark:text-primary-400 font-semibold mt-0.5">
                        {doctor.specialty || "General Medicine"}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {doctor.department || "Clinical Department"}
                      </p>
                    </div>
                    <StatusBadge status="Available" />
                  </div>

                  <div className="grid grid-cols-2 gap-2 mb-5">
                    <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 flex items-center justify-center gap-1">
                        <Calendar size={10} /> Days
                      </p>
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                        {daysCount} / wk
                      </p>
                    </div>
                    <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 flex items-center justify-center gap-1">
                        <Clock size={10} /> Slots
                      </p>
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                        {slotsCount} slots
                      </p>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleBookAppointment(doctor)}
                  className="w-full py-2.5 px-4 rounded-full text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all aura-btn-primary"
                >
                  <span>Book Appointment</span>
                  <ArrowRight size={15} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
