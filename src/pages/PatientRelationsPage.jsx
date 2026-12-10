// src/pages/PatientRelationsPage.jsx
// MediCare Pro — Unified Patient Relations Module
// Consolidates: Overview, Reports, Complaints, and Contact Messages
import { useState, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import ReportsPage from "./ReportsPage";
import ComplaintsPage from "./ComplaintsPage";
import ContactPage from "./ContactPage";
import { PageHeader, StatCard, StatusBadge, ActionButton } from "../components/ui";

export default function PatientRelationsPage({
  darkMode,
  appointments = [],
  addToast = () => {},
  initialTab,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get("tab") || initialTab || "overview";
  const [activeTab, setActiveTab] = useState(urlTab);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    const tabFromUrl = searchParams.get("tab");
    if (tabFromUrl && tabFromUrl !== activeTab) {
      setActiveTab(tabFromUrl);
    }
  }, [searchParams]);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId });
  };

  // Load complaints and contact metrics from localStorage
  const complaints = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem("complaints") || "[]");
    } catch {
      return [];
    }
  }, [activeTab]);

  const stats = useMemo(() => {
    const totalComplaints = complaints.length;
    const pendingComplaints = complaints.filter(
      (c) => c.status === "Pending" || !c.status
    ).length;
    const inProgressComplaints = complaints.filter(
      (c) => c.status === "In Progress" || c.status === "Under Review"
    ).length;
    const resolvedComplaints = complaints.filter(
      (c) => c.status === "Resolved" || c.status === "Closed"
    ).length;
    const resolutionRate =
      totalComplaints > 0
        ? Math.round((resolvedComplaints / totalComplaints) * 100)
        : 100;

    return {
      totalComplaints,
      pendingComplaints,
      inProgressComplaints,
      resolvedComplaints,
      resolutionRate,
      departmentsActive: 6,
    };
  }, [complaints]);

  const tabs = [
    { id: "overview", label: "Overview", icon: "📊" },
    { id: "reports", label: "Operational Reports", icon: "📑" },
    { id: "complaints", label: "Complaints & Grievances", icon: "💬", badge: stats.pendingComplaints },
    { id: "contact", label: "Contact & Directory", icon: "📞" },
  ];

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 animate-fadeIn">
      <PageHeader
        title="Patient Relations & Support"
        subtitle="Unified coordination for operational analytics, grievance management, and department communications"
        icon="contact"
      />

      {/* Tab Sub-Navigation */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-full frost-panel mb-6 w-fit">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-full text-xs sm:text-sm font-semibold transition-all ${
                isActive
                  ? "aura-btn-primary text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <span>{tab.icon}</span>
              <span>{tab.label}</span>
              {Boolean(tab.badge && tab.badge > 0) && (
                <span
                  className={`ml-0.5 px-2 py-0.5 text-[11px] rounded-full font-bold tabular-nums ${
                    isActive ? "bg-white text-primary-700" : "bg-amber-500 text-white"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Overview Summary */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              title="Total Grievances"
              value={stats.totalComplaints}
              icon="feedback"
              color="primary"
              subtitle="Logged patient feedback"
            />
            <StatCard
              title="Pending Review"
              value={stats.pendingComplaints}
              icon="alert"
              color="amber"
              subtitle="Requires department follow-up"
            />
            <StatCard
              title="Resolved Matters"
              value={stats.resolvedComplaints}
              icon="check"
              color="emerald"
              subtitle="Closed with patient consent"
            />
            <StatCard
              title="Resolution Rate"
              value={`${stats.resolutionRate}%`}
              icon="trend"
              color="cyan"
              subtitle="Overall satisfaction index"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Quick Actions & Departmental Status */}
            <div className="frost-panel rounded-2xl p-6">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-1.5">
                Service Channels
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                Direct channels for patient inquiries, grievance escalations, and performance audits.
              </p>
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => handleTabChange("complaints")}
                  className="selector-pill w-full flex items-center justify-between p-3.5 rounded-2xl text-left"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Register New Complaint
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Record feedback from patient desk
                    </p>
                  </div>
                  <span className="text-primary-600 dark:text-primary-400 font-bold">→</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleTabChange("reports")}
                  className="selector-pill w-full flex items-center justify-between p-3.5 rounded-2xl text-left"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      View Analytics Reports
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Hospital financial and operational audit
                    </p>
                  </div>
                  <span className="text-primary-600 dark:text-primary-400 font-bold">→</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleTabChange("contact")}
                  className="selector-pill w-full flex items-center justify-between p-3.5 rounded-2xl text-left"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Department Contacts
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Helpline directory and contact dispatch
                    </p>
                  </div>
                  <span className="text-primary-600 dark:text-primary-400 font-bold">→</span>
                </button>
              </div>
            </div>

            {/* Recent Complaints Log Preview */}
            <div className="lg:col-span-2 frost-panel rounded-2xl p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Recent Grievance Submissions
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Latest active records logged into MediCare Pro
                  </p>
                </div>
                <ActionButton
                  label="Open Complaints Desk"
                  variant="default"
                  size="sm"
                  onClick={() => handleTabChange("complaints")}
                />
              </div>

              {complaints.length === 0 ? (
                <div className="text-center py-10 text-sm text-slate-500 dark:text-slate-400">
                  No complaints registered in the system. The patient relations queue is clear.
                </div>
              ) : (
                <div className="space-y-3">
                  {complaints.slice(0, 4).map((item) => (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/60 bg-white/70 dark:bg-slate-900/50 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                            {item.subject}
                          </span>
                          <span className="text-xs font-mono text-primary-600 dark:text-primary-400">
                            {item.ref}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          From: {item.name} &bull; Dept: {item.dept || "General"} &bull; {item.date}
                        </p>
                      </div>
                      <StatusBadge status={item.status || "Pending"} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Operational Reports */}
      {activeTab === "reports" && (
        <div className="rounded-2xl">
          <ReportsPage darkMode={darkMode} appointments={appointments} />
        </div>
      )}

      {/* Tab 3: Complaints Desk */}
      {activeTab === "complaints" && (
        <div className="rounded-2xl">
          <ComplaintsPage darkMode={darkMode} addToast={addToast} />
        </div>
      )}

      {/* Tab 4: Contact Directory */}
      {activeTab === "contact" && (
        <div className="rounded-2xl">
          <ContactPage darkMode={darkMode} />
        </div>
      )}
    </div>
  );
}
