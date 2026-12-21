import { useState, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  FlaskConical,
  Plus,
  AlertCircle,
  RefreshCw,
  Info,
  X,
  Eye,
  ShieldAlert,
} from "lucide-react";
import { PageHeader, StatCard, StatusBadge, SearchInput, ActionButton } from "../components/ui/index";
import XRaySharingPage from "./XRaySharingPage";
import PatientSelector from "../components/PatientSelector";
import {
  fetchPatientLabReports,
  fetchLabReportById,
  createLabReport,
} from "../api/labReports";

const ABNORMAL_FLAGS = [
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
  { value: "critical_low", label: "Critical Low" },
  { value: "critical_high", label: "Critical High" },
];

function getErrorMessage(err, fallback) {
  if (!err) return fallback;
  if (err.status === 401) return "Session expired or unauthorized. Please sign in again.";
  if (err.status === 403) return "Access denied. You do not have permission to view or record lab reports for this patient.";
  return err.data?.error?.message || err.data?.message || err.message || fallback;
}

export default function LaboratoryPage({ darkMode, initialTab }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get("tab") || initialTab || "lab";
  const [activeTab, setActiveTab] = useState(urlTab);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const tabFromUrl = searchParams.get("tab");
    if (tabFromUrl && tabFromUrl !== activeTab) setActiveTab(tabFromUrl);
  }, [searchParams, activeTab]);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId });
  };

  const [selectedPatientId, setSelectedPatientId] = useState("");
  const [search, setSearch] = useState("");
  const [flagFilter, setFlagFilter] = useState("All");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [viewingReportId, setViewingReportId] = useState(null);
  const [toast, setToast] = useState(null);

  const [form, setForm] = useState({
    testName: "",
    resultValue: "",
    unit: "",
    referenceRange: "",
    abnormalFlag: "normal",
    reportDate: new Date().toISOString().split("T")[0],
    notes: "",
  });

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const {
    data: reports = [],
    isLoading: reportsLoading,
    isError: reportsError,
    error: reportsErrObj,
    refetch: refetchReports,
  } = useQuery({
    queryKey: ["patient-lab-reports", selectedPatientId],
    queryFn: () => fetchPatientLabReports(selectedPatientId),
    enabled: Boolean(selectedPatientId),
    staleTime: 30_000,
  });

  const {
    data: reportDetail,
    isLoading: detailLoading,
  } = useQuery({
    queryKey: ["lab-report-detail", viewingReportId],
    queryFn: () => fetchLabReportById(viewingReportId),
    enabled: Boolean(viewingReportId),
  });

  const createMutation = useMutation({
    mutationFn: createLabReport,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["patient-lab-reports", selectedPatientId] });
    },
  });

  const filteredReports = useMemo(() => {
    const term = search.trim().toLowerCase();
    return reports.filter((r) => {
      const testName = String(r.test_name || r.testName || "").toLowerCase();
      const resultVal = String(r.result_value || r.resultValue || "").toLowerCase();
      const flag = r.abnormal_flag || r.abnormalFlag || "normal";
      const matchesSearch = !term || testName.includes(term) || resultVal.includes(term);
      const matchesFlag = flagFilter === "All" || flag === flagFilter;
      return matchesSearch && matchesFlag;
    });
  }, [reports, search, flagFilter]);

  const stats = useMemo(() => {
    let normal = 0;
    let abnormal = 0;
    let critical = 0;
    reports.forEach((r) => {
      const flag = r.abnormal_flag || r.abnormalFlag || "normal";
      if (flag === "critical_low" || flag === "critical_high") critical += 1;
      else if (flag === "low" || flag === "high") abnormal += 1;
      else normal += 1;
    });
    return { total: reports.length, normal, abnormal, critical };
  }, [reports]);

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!selectedPatientId) {
      showToast("Please select a patient first.", "error");
      return;
    }
    try {
      await createMutation.mutateAsync({
        patientId: selectedPatientId,
        testName: form.testName.trim(),
        resultValue: form.resultValue.trim(),
        ...(form.unit.trim() ? { unit: form.unit.trim() } : {}),
        ...(form.referenceRange.trim() ? { referenceRange: form.referenceRange.trim() } : {}),
        abnormalFlag: form.abnormalFlag,
        ...(form.reportDate ? { reportDate: form.reportDate } : {}),
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      });
      setShowCreateModal(false);
      setForm({
        testName: "",
        resultValue: "",
        unit: "",
        referenceRange: "",
        abnormalFlag: "normal",
        reportDate: new Date().toISOString().split("T")[0],
        notes: "",
      });
      showToast("Lab report recorded in clinical database.");
    } catch (err) {
      showToast(getErrorMessage(err, "Failed to save lab report."), "error");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <PageHeader
          title="Laboratory & Imaging Services"
          subtitle="Patient-scoped clinical pathology reports & radiology imaging"
          icon={<FlaskConical size={20} />}
          actions={
            activeTab === "lab" ? (
              <ActionButton
                onClick={() => setShowCreateModal(true)}
                icon={() => <Plus size={15} />}
                label="Record Lab Report"
                primary
                disabled={!selectedPatientId}
              />
            ) : null
          }
        />

        {/* Diagnostic Sub-Navigation */}
        <div className="flex items-center gap-1.5 p-1.5 rounded-2xl border mb-6 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 shadow-sm w-fit">
          <button
            type="button"
            onClick={() => handleTabChange("lab")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition ${
              activeTab === "lab"
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800"
            }`}
          >
            <span>Lab Tests & Diagnostics</span>
          </button>
          <button
            type="button"
            onClick={() => handleTabChange("xray")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition ${
              activeTab === "xray"
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800"
            }`}
          >
            <span>X-Ray & Medical Imaging</span>
          </button>
        </div>

        {activeTab === "xray" ? (
          <div className="rounded-2xl">
            <XRaySharingPage darkMode={darkMode} />
          </div>
        ) : (
          <>
            <div className="mb-5 rounded-2xl border border-sky-200/80 dark:border-sky-500/30 bg-sky-50/70 dark:bg-sky-900/20 px-4 py-3 flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200">
              <Info size={16} className="shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
              <span>
                Lab reports are loaded per patient via <code className="font-mono">GET /api/patients/:patientId/lab-reports</code>. Hospital-wide lab listing, editing, and deletion are not currently supported by the backend API.
              </span>
            </div>

            {/* Patient Selector */}
            <div className="frost-panel rounded-2xl p-4 mb-6 flex flex-col md:flex-row items-stretch md:items-end gap-3">
              <div className="flex-1 min-w-[260px]">
                <PatientSelector
                  label="Select Patient"
                  value={selectedPatientId}
                  onChange={setSelectedPatientId}
                  autoSelectFirst
                />
              </div>
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Filter Reports
                </label>
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Search test name or result..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Flag
                </label>
                <select
                  value={flagFilter}
                  onChange={(e) => setFlagFilter(e.target.value)}
                  className="aura-input px-3 py-2 text-sm rounded-xl"
                >
                  <option value="All">All Flags</option>
                  {ABNORMAL_FLAGS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
              <StatCard label="Total Reports" value={stats.total} icon="activity" color="primary" />
              <StatCard label="Normal" value={stats.normal} icon="check" color="emerald" />
              <StatCard label="Abnormal" value={stats.abnormal} icon="alert" color="amber" />
              <StatCard label="Critical" value={stats.critical} icon="warning" color="rose" />
            </div>

            {!selectedPatientId ? (
              <div className="frost-panel rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                Select a patient above to view or record laboratory reports.
              </div>
            ) : reportsLoading ? (
              <div className="frost-panel rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                Loading lab reports for selected patient...
              </div>
            ) : reportsError ? (
              <div className="frost-panel rounded-2xl p-6 text-center">
                <AlertCircle size={26} className="mx-auto text-rose-500 mb-2" />
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Unable to load lab reports
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
                  {getErrorMessage(reportsErrObj, "Failed to fetch patient lab reports.")}
                </p>
                <button
                  type="button"
                  onClick={() => refetchReports()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-primary-600 text-white"
                >
                  <RefreshCw size={13} /> Retry
                </button>
              </div>
            ) : filteredReports.length === 0 ? (
              <div className="frost-panel rounded-2xl p-12 text-center text-sm text-slate-500 dark:text-slate-400">
                No lab reports found for this patient. Click &ldquo;Record Lab Report&rdquo; to add one.
              </div>
            ) : (
              <div className="frost-panel rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400 uppercase text-xs tracking-wider">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Test Name</th>
                        <th className="px-4 py-3 font-semibold">Result</th>
                        <th className="px-4 py-3 font-semibold">Reference Range</th>
                        <th className="px-4 py-3 font-semibold">Flag</th>
                        <th className="px-4 py-3 font-semibold">Report Date</th>
                        <th className="px-4 py-3 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-slate-700/50">
                      {filteredReports.map((r) => {
                        const flag = r.abnormal_flag || r.abnormalFlag || "normal";
                        const isCrit = flag === "critical_low" || flag === "critical_high";
                        return (
                          <tr
                            key={r.id}
                            className={isCrit ? "bg-rose-50/60 dark:bg-rose-900/15" : "hover:bg-slate-50/70 dark:hover:bg-slate-800/40"}
                          >
                            <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                              {r.test_name || r.testName}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-800 dark:text-slate-200">
                              {r.result_value || r.resultValue} {r.unit || ""}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                              {r.reference_range || r.referenceRange || "—"}
                            </td>
                            <td className="px-4 py-3">
                              <StatusBadge status={flag} />
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                              {(r.report_date || r.reportDate || "").slice(0, 10) || "—"}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => setViewingReportId(r.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-primary-600 dark:text-primary-300"
                              >
                                <Eye size={12} /> View
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}

        {/* Create Lab Report Modal */}
        {showCreateModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl w-full max-w-lg p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Record Lab Report
                </h3>
                <button type="button" onClick={() => setShowCreateModal(false)} aria-label="Close">
                  <X size={18} className="text-slate-400" />
                </button>
              </div>
              <form onSubmit={handleCreateSubmit} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Test Name *
                  </label>
                  <input
                    required
                    value={form.testName}
                    onChange={(e) => setForm((f) => ({ ...f, testName: e.target.value }))}
                    placeholder="e.g., Serum Creatinine, HbA1c"
                    className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Result Value *
                    </label>
                    <input
                      required
                      value={form.resultValue}
                      onChange={(e) => setForm((f) => ({ ...f, resultValue: e.target.value }))}
                      placeholder="e.g., 1.8"
                      className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Unit
                    </label>
                    <input
                      value={form.unit}
                      onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                      placeholder="e.g., mg/dL"
                      className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Reference Range
                    </label>
                    <input
                      value={form.referenceRange}
                      onChange={(e) => setForm((f) => ({ ...f, referenceRange: e.target.value }))}
                      placeholder="e.g., 0.7 - 1.3"
                      className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                      Abnormal Flag
                    </label>
                    <select
                      value={form.abnormalFlag}
                      onChange={(e) => setForm((f) => ({ ...f, abnormalFlag: e.target.value }))}
                      className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                    >
                      {ABNORMAL_FLAGS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Report Date
                  </label>
                  <input
                    type="date"
                    value={form.reportDate}
                    onChange={(e) => setForm((f) => ({ ...f, reportDate: e.target.value }))}
                    className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Clinical Notes
                  </label>
                  <textarea
                    rows={2}
                    value={form.notes}
                    onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                    className="aura-input w-full px-3 py-2 text-sm rounded-xl"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={createMutation.isPending}
                    className="aura-btn-primary px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
                  >
                    {createMutation.isPending ? "Saving..." : "Save Report"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* View Report Detail Modal */}
        {viewingReportId && (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl w-full max-w-lg p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Lab Report Details
                </h3>
                <button type="button" onClick={() => setViewingReportId(null)} aria-label="Close">
                  <X size={18} className="text-slate-400" />
                </button>
              </div>
              {detailLoading ? (
                <p className="text-sm text-slate-500">Loading report details...</p>
              ) : reportDetail?.data ? (
                <div className="space-y-3 text-sm">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <p className="text-xs text-slate-400">Test</p>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {reportDetail.data.test_name || reportDetail.data.testName}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Result</p>
                      <p className="font-mono font-semibold text-slate-900 dark:text-white">
                        {reportDetail.data.result_value || reportDetail.data.resultValue}{" "}
                        {reportDetail.data.unit || ""}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Reference Range</p>
                      <p className="text-slate-700 dark:text-slate-300">
                        {reportDetail.data.reference_range || reportDetail.data.referenceRange || "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Flag</p>
                      <StatusBadge
                        status={reportDetail.data.abnormal_flag || reportDetail.data.abnormalFlag || "normal"}
                      />
                    </div>
                  </div>
                  {reportDetail.data.notes && (
                    <div>
                      <p className="text-xs text-slate-400">Notes</p>
                      <p className="text-slate-700 dark:text-slate-300">{reportDetail.data.notes}</p>
                    </div>
                  )}
                  {Array.isArray(reportDetail.safetyFlags) && reportDetail.safetyFlags.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700">
                      <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5 mb-1">
                        <ShieldAlert size={14} /> Clinical Safety Flags
                      </p>
                      <ul className="list-disc pl-4 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                        {reportDetail.safetyFlags.map((sf, idx) => (
                          <li key={idx}>{sf.message || JSON.stringify(sf)}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-rose-600">Unable to load report details.</p>
              )}
            </div>
          </div>
        )}

        {toast && (
          <div
            role="status"
            className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-lg text-xs font-semibold text-white ${
              toast.type === "error" ? "bg-rose-600" : "bg-emerald-600"
            }`}
          >
            {toast.message}
          </div>
        )}
      </div>
    </div>
  );
}
