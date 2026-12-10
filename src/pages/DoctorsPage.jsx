// src/pages/DoctorsPage.jsx
// AURA MED frosted-glass Doctors Directory preserving all filtering and booking flows.
import { useState, useMemo } from "react";
import { ArrowRight, Download, Search, Star, Stethoscope } from "lucide-react";
import { DOCTORS } from "../data/doctors";
import { StatCard, StatusBadge, ActionButton, PageHeader, SearchInput } from "../components/ui";

const SPECIALTIES = ["All", ...new Set(DOCTORS.map((d) => d.spec))];

export default function DoctorsPage({ setPage, setSelectedDoctorFromPage }) {
  const [search, setSearch] = useState("");
  const [specFilter, setSpecFilter] = useState("All");

  const filtered = useMemo(
    () =>
      DOCTORS.filter((d) => {
        const q = search.toLowerCase();
        return (
          (d.name.toLowerCase().includes(q) ||
            d.spec.toLowerCase().includes(q) ||
            d.hospital?.toLowerCase().includes(q)) &&
          (specFilter === "All" || d.spec === specFilter)
        );
      }),
    [search, specFilter]
  );

  const stats = useMemo(
    () => ({
      total: DOCTORS.length,
      available: DOCTORS.filter((d) => d.status === "Available").length,
      unavailable: DOCTORS.filter((d) => d.status === "Unavailable").length,
      specializations: new Set(DOCTORS.map((d) => d.spec)).size,
    }),
    []
  );

  const handleBookAppointment = (doctor) => {
    setSelectedDoctorFromPage?.(doctor);
    setPage?.("Dashboard");
  };

  const handleExportDirectory = () => {
    const header = ["Name", "Specialization", "Hospital", "Experience", "Rating", "Fee", "Status"];
    const rows = filtered.map((d) =>
      [d.name, d.spec, d.hospital || "MediCare Pro Hospital", d.exp, d.rating, d.fee || "₹500", d.status]
        .map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`)
        .join(",")
    );
    const blob = new Blob([[header.join(","), ...rows].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "medicare-doctors-directory.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Doctors Directory"
        subtitle="Browse specialist physicians, clinical availability, and schedule consultations"
        icon={<Stethoscope size={20} />}
        actions={
          <ActionButton
            icon={() => <Download size={14} />}
            label="Export Directory"
            variant="ghost"
            onClick={handleExportDirectory}
          />
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-7">
        <StatCard label="Total Doctors" value={stats.total} icon="users" color="primary" />
        <StatCard label="Available Today" value={stats.available} icon="check" color="emerald" />
        <StatCard label="Unavailable" value={stats.unavailable} icon="x" color="rose" />
        <StatCard label="Specializations" value={stats.specializations} icon="activity" color="cyan" />
      </div>

      {/* Filter Bar */}
      <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by name, specialization, or hospital..."
          />
        </div>
        <select
          value={specFilter}
          onChange={(e) => setSpecFilter(e.target.value)}
          className="aura-input px-3.5 py-2.5 text-sm rounded-xl"
        >
          {SPECIALTIES.map((s) => (
            <option key={s} value={s}>
              {s} {s === "All" ? `(${DOCTORS.length})` : `(${DOCTORS.filter((d) => d.spec === s).length})`}
            </option>
          ))}
        </select>
      </div>

      {/* Specialists Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {filtered.map((doctor) => {
          const isAvailable = doctor.status === "Available";
          return (
            <div
              key={doctor.id}
              className="frost-panel frost-panel-interactive rounded-2xl p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start gap-3.5 mb-4">
                  <div
                    className={`w-13 h-13 w-12 h-12 rounded-2xl flex items-center justify-center text-lg font-bold text-white shrink-0 shadow-md ${
                      isAvailable
                        ? "bg-gradient-to-br from-[#5daeff] to-[#2589ff] shadow-primary-500/25"
                        : "bg-gradient-to-br from-slate-400 to-slate-500"
                    }`}
                  >
                    {doctor.name?.split(" ")[1]?.charAt(0) || doctor.name?.charAt(0) || "?"}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-slate-900 dark:text-white text-base leading-tight truncate">
                      {doctor.name}
                    </h3>
                    <p className="text-xs text-primary-600 dark:text-primary-400 font-semibold mt-0.5">
                      {doctor.spec}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {doctor.hospital || "MediCare Pro Hospital"}
                    </p>
                  </div>
                  <StatusBadge status={doctor.status} />
                </div>

                <div className="grid grid-cols-2 gap-2 mb-5">
                  <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                    <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                      Experience
                    </p>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                      {doctor.exp}
                    </p>
                  </div>
                  <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                    <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                      Rating
                    </p>
                    <p className="text-sm font-semibold text-amber-600 dark:text-amber-400 mt-0.5 inline-flex items-center gap-1 tabular-nums">
                      <Star size={12} className="fill-amber-400 text-amber-400" />
                      {doctor.rating}
                    </p>
                  </div>
                  <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                    <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                      Reviews
                    </p>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                      {doctor.reviews}
                    </p>
                  </div>
                  <div className="bg-white/70 dark:bg-slate-900/50 border border-white/80 dark:border-slate-700/60 rounded-xl p-2.5 text-center">
                    <p className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                      Consult Fee
                    </p>
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mt-0.5 tabular-nums">
                      {doctor.fee || "₹500"}
                    </p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleBookAppointment(doctor)}
                disabled={!isAvailable}
                className={`w-full py-2.5 px-4 rounded-full text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all ${
                  isAvailable
                    ? "aura-btn-primary"
                    : "bg-slate-200/70 dark:bg-slate-800 text-slate-400 cursor-not-allowed"
                }`}
              >
                <span>{isAvailable ? "Book Appointment" : "Currently Unavailable"}</span>
                {isAvailable && <ArrowRight size={15} />}
              </button>
            </div>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <div className="frost-panel rounded-2xl text-center py-16 px-6">
          <Search size={30} className="mx-auto text-slate-400 mb-3" />
          <p className="text-slate-700 dark:text-slate-200 font-semibold">
            No doctors match your search
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Try clearing your filters or searching another specialty.
          </p>
        </div>
      )}
    </div>
  );
}
