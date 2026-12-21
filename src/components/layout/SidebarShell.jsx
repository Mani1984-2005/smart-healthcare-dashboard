import { useState, useMemo } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FlaskConical,
  Home,
  LayoutDashboard,
  MapPin,
  Menu,
  MessageSquareHeart,
  Pill,
  ScanLine,
  Search,
  Settings,
  Sparkles,
  Stethoscope,
  UserCircle,
  Users,
  UserCheck,
} from "lucide-react";
import Drawer from "../ui/Drawer";

const NAV_ITEMS = [
  { id: "Home", label: "Overview", icon: Home, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
  { id: "Dashboard", label: "Dashboard", icon: LayoutDashboard, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
  { id: "Patients", label: "Patients", icon: Users, roles: ["Admin", "Hospital", "Doctor", "Receptionist"] },
  { id: "Doctors", label: "Doctors", icon: Stethoscope, roles: ["Admin", "Hospital", "Receptionist", "Patient"] },
  { id: "Laboratory", label: "Laboratory", icon: FlaskConical, roles: ["Admin", "Hospital", "Doctor"] },
  { id: "Prescription OCR", label: "Prescription OCR", icon: ScanLine, roles: ["Admin", "Hospital", "Doctor"] },
  { id: "AI Clinical Assistant", label: "AI Clinical Assistant", icon: Sparkles, roles: ["Admin", "Hospital", "Doctor"] },
  { id: "Clinical AI", label: "Clinical Safety AI", icon: Activity, roles: ["Admin", "Hospital", "Doctor"] },
  { id: "Geo Intelligence", label: "Geo Intelligence", icon: MapPin, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
  { id: "Pharmacy", label: "Pharmacy", icon: Pill, roles: ["Admin", "Hospital"] },
  { id: "Billing", label: "Billing", icon: CreditCard, roles: ["Admin", "Hospital", "Receptionist"] },
  { id: "Staff", label: "Staff", icon: UserCheck, roles: ["Admin", "Hospital"] },
  { id: "Patient Relations", label: "Patient Relations", icon: MessageSquareHeart, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
  { id: "Profile", label: "Profile", icon: UserCircle, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
  { id: "Settings", label: "Settings", icon: Settings, roles: ["Admin", "Hospital", "Doctor", "Receptionist", "Patient"] },
];

export default function SidebarShell({ page, onNavigate, userRole = "Admin" }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [navSearch, setNavSearch] = useState("");

  const visibleItems = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    return NAV_ITEMS.filter((item) => {
      const roleOk = item.roles.includes(userRole) || userRole === "Admin" || userRole === "Hospital";
      const searchOk = !q || item.label.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
      return roleOk && searchOk;
    });
  }, [userRole, navSearch]);

  const handleSelect = (id) => {
    onNavigate?.(id);
    setMobileOpen(false);
  };

  const renderNavList = (isCollapsed = false) => (
    <div className="flex flex-col h-full">
      {!isCollapsed && (
        <div className="p-2.5 border-b border-slate-200/60 dark:border-slate-800/70">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="Jump to module..."
              aria-label="Search navigation modules"
              className="aura-input w-full pl-8 pr-2.5 py-1.5 text-xs rounded-xl"
            />
          </div>
        </div>
      )}
      <nav aria-label="Module navigation" className="flex-1 overflow-y-auto p-2.5 space-y-1">
        {visibleItems.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-4">No matching modules</p>
        ) : (
          visibleItems.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                title={isCollapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                  active
                    ? "bg-primary-600 text-white shadow-sm shadow-primary-500/25"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800/80"
                } ${isCollapsed ? "justify-center" : ""}`}
              >
                <Icon size={16} className="shrink-0" />
                {!isCollapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })
        )}
      </nav>
    </div>
  );

  return (
    <>
      {/* Mobile Sidebar Trigger */}
      <div className="lg:hidden fixed bottom-4 left-4 z-40">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="Open workspace navigation"
          className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-slate-900/90 dark:bg-primary-600 text-white text-xs font-semibold shadow-xl backdrop-blur-md"
        >
          <Menu size={15} />
          <span>Modules</span>
        </button>
      </div>

      <Drawer open={mobileOpen} title={`${userRole} Workspace`} onClose={() => setMobileOpen(false)}>
        {renderNavList(false)}
      </Drawer>

      {/* Desktop Collapsible Sidebar */}
      <aside
        aria-label="Workspace sidebar"
        className={`hidden lg:flex flex-col shrink-0 border-r border-slate-200/70 dark:border-slate-800/80 bg-white/50 dark:bg-slate-900/45 transition-all duration-200 ${
          collapsed ? "w-[72px]" : "w-60"
        }`}
      >
        <div className="flex items-center justify-between px-3.5 py-3 border-b border-slate-200/60 dark:border-slate-800/70">
          {!collapsed && (
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {userRole} Workspace
            </span>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="p-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 ml-auto"
          >
            {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
        </div>

        {renderNavList(collapsed)}
      </aside>
    </>
  );
}
