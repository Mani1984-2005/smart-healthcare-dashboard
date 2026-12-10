// src/pages/StaffPage.jsx
// AURA MED frosted-glass Staff Directory with multi-faceted pill filtering.
import { useState } from "react";
import { Search } from "lucide-react";
import { STAFF } from "../data/staff";
import { StatCard, StatusBadge, PageHeader, SearchInput } from "../components/ui";

export default function StaffPage() {
  const [deptFilter, setDeptFilter] = useState("All");
  const [attendanceFilter, setAttendanceFilter] = useState("All");
  const [salaryFilter, setSalaryFilter] = useState("All");
  const [roleFilter, setRoleFilter] = useState("All");
  const [search, setSearch] = useState("");

  const departments = ["All", ...new Set(STAFF.map((item) => item.dept))];
  const roles = ["All", ...new Set(STAFF.map((item) => item.role))];

  const filtered = STAFF.filter((item) => {
    const matchDept = deptFilter === "All" || item.dept === deptFilter;
    const matchAttendance = attendanceFilter === "All" || item.attendance === attendanceFilter;
    const matchSalary = salaryFilter === "All" || item.salary === salaryFilter;
    const matchRole = roleFilter === "All" || item.role === roleFilter;
    const matchSearch =
      search === "" ||
      item.name.toLowerCase().includes(search.toLowerCase()) ||
      item.role.toLowerCase().includes(search.toLowerCase()) ||
      item.dept.toLowerCase().includes(search.toLowerCase());
    return matchDept && matchAttendance && matchSalary && matchRole && matchSearch;
  });

  const FilterPill = ({ value, active, onClick }) => (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap ${
        active
          ? "aura-btn-primary text-white"
          : "selector-pill text-slate-600 dark:text-slate-300"
      }`}
    >
      {value}
    </button>
  );

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6 animate-fadeIn">
      <PageHeader
        title="Staff Management"
        subtitle="Hospital workforce directory, shift rosters, attendance tracking, and payroll status"
        icon="staff"
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Total Staff" value={STAFF.length} icon="users" color="primary" />
        <StatCard
          label="Present Today"
          value={STAFF.filter((s) => s.attendance === "Present").length}
          icon="check"
          color="emerald"
        />
        <StatCard
          label="Absent"
          value={STAFF.filter((s) => s.attendance === "Absent").length}
          icon="x"
          color="rose"
        />
        <StatCard
          label="Salary Pending"
          value={STAFF.filter((s) => s.salary === "Pending").length}
          icon="clock"
          color="amber"
        />
      </div>

      {/* Filters Panel */}
      <div className="frost-panel rounded-2xl p-5 space-y-4">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search by name, role, or department..."
        />
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            Department
          </p>
          <div className="flex gap-2 flex-wrap">
            {departments.map((dept) => (
              <FilterPill
                key={dept}
                value={dept}
                active={deptFilter === dept}
                onClick={() => setDeptFilter(dept)}
              />
            ))}
          </div>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            Role
          </p>
          <div className="flex gap-2 flex-wrap">
            {roles.map((role) => (
              <FilterPill
                key={role}
                value={role}
                active={roleFilter === role}
                onClick={() => setRoleFilter(role)}
              />
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-6 pt-1">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Attendance
            </p>
            <div className="flex gap-2">
              {["All", "Present", "Absent"].map((val) => (
                <FilterPill
                  key={val}
                  value={val}
                  active={attendanceFilter === val}
                  onClick={() => setAttendanceFilter(val)}
                />
              ))}
            </div>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Salary Status
            </p>
            <div className="flex gap-2">
              {["All", "Paid", "Pending"].map((val) => (
                <FilterPill
                  key={val}
                  value={val}
                  active={salaryFilter === val}
                  onClick={() => setSalaryFilter(val)}
                />
              ))}
            </div>
          </div>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Showing {filtered.length} of {STAFF.length} staff members
        </p>
      </div>

      {filtered.length === 0 ? (
        <div className="frost-panel rounded-2xl flex flex-col items-center justify-center py-16 px-6 text-center">
          <Search size={28} className="text-slate-400 mb-3" />
          <p className="font-semibold text-base text-slate-800 dark:text-slate-100">
            No staff members found
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Try adjusting your filters or search query.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="frost-panel frost-panel-interactive rounded-2xl p-5"
            >
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] text-white flex items-center justify-center text-lg font-semibold shadow-md shadow-primary-500/20 shrink-0">
                  {item.name[0]}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                    {item.name}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {item.role} &mdash; {item.dept}
                  </p>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-white/80 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-slate-600 dark:text-slate-300 tabular-nums">
                      {item.exp} exp
                    </span>
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-white/80 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                      {item.shift} shift
                    </span>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <StatusBadge status={item.attendance} />
                  <StatusBadge status={item.salary === "Paid" ? "Paid" : "Pending"} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
