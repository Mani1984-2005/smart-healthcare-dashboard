import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, ChevronLeft, ChevronRight, RefreshCw, AlertCircle } from "lucide-react";
import { fetchPatients } from "../api/patients";

const PAGE_LIMIT = 20;

export function normalizePatientsPageResponse(res, fallbackPage = 1, fallbackLimit = PAGE_LIMIT) {
  const rows = Array.isArray(res)
    ? res
    : Array.isArray(res?.data)
      ? res.data
      : [];
  const pagination = res?.pagination || {
    page: fallbackPage,
    limit: fallbackLimit,
    total: rows.length,
    totalPages: Math.max(1, Math.ceil(rows.length / fallbackLimit)),
  };
  return { rows, pagination };
}

function getPatientErrorMessage(err) {
  if (!err) return "Unable to load patients.";
  if (err.status === 401) return "Session expired or unauthorized. Please sign in again.";
  if (err.status === 403) return "Access denied. You do not have permission to list patients.";
  return err.data?.error?.message || err.data?.message || err.message || "Unable to load patients.";
}

export default function PatientSelector({
  value,
  onChange,
  label = "Patient",
  required = false,
  disabled = false,
  autoSelectFirst = false,
}) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const {
    data: rawResponse,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["patients-selector", { search: debouncedSearch, page, limit: PAGE_LIMIT }],
    queryFn: ({ signal }) =>
      fetchPatients(
        {
          page,
          limit: PAGE_LIMIT,
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
        },
        { signal }
      ),
    staleTime: 30_000,
  });

  const { rows: patients, pagination } = normalizePatientsPageResponse(
    rawResponse,
    page,
    PAGE_LIMIT
  );

  useEffect(() => {
    if (autoSelectFirst && !value && patients.length > 0 && onChange) {
      onChange(patients[0].id);
    }
  }, [autoSelectFirst, value, patients, onChange]);

  const totalPages = Math.max(1, Number(pagination.totalPages || 1));
  const total = Number(pagination.total ?? patients.length);

  return (
    <div className="space-y-2">
      {label && (
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
          {label} {required ? "*" : ""}
        </label>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search patient name or MRN..."
            disabled={disabled}
            aria-label="Search patients"
            className="aura-input w-full pl-8 pr-3 py-2 text-xs rounded-xl"
          />
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
          <button
            type="button"
            disabled={disabled || page <= 1 || isLoading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label="Previous patients page"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="tabular-nums px-1">
            Pg {page}/{totalPages} ({total})
          </span>
          <button
            type="button"
            disabled={disabled || page >= totalPages || isLoading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            aria-label="Next patients page"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-1.5">
          Loading patients...
        </div>
      ) : isError ? (
        <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
          <span className="flex items-center gap-1.5">
            <AlertCircle size={14} /> {getPatientErrorMessage(error)}
          </span>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600 text-white font-semibold"
          >
            <RefreshCw size={11} /> Retry
          </button>
        </div>
      ) : patients.length === 0 ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-1.5">
          {debouncedSearch
            ? `No patients found matching "${debouncedSearch}".`
            : "No patients available in this hospital."}
        </div>
      ) : (
        <select
          required={required}
          disabled={disabled}
          value={value || ""}
          onChange={(e) => onChange?.(e.target.value)}
          aria-label="Select patient"
          className="aura-input w-full px-3 py-2 text-sm rounded-xl"
        >
          <option value="">Choose a patient...</option>
          {patients.map((p) => (
            <option key={p.id} value={p.id}>
              {p.fullName || p.full_name || p.name} {p.mrn ? `(${p.mrn})` : ""}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
