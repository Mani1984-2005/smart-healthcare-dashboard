// src/components/Navbar.jsx
// AURA MED Frosted-Glass Studio Header Bar with role-aware consolidated navigation.
import { useState, useRef, useEffect } from "react";
import {
  ChevronDown,
  LogOut,
  Menu,
  Moon,
  Sun,
  User,
  X,
} from "lucide-react";

export default function Navbar({
  page,
  setPage,
  darkMode,
  setDarkMode,
  user,
  onLogout,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const moreRef = useRef(null);
  const profileRef = useRef(null);

  const role = user?.role || "Admin";

  const roleLinks = {
    Patient: [
      "Home",
      "Dashboard",
      "Doctors",
      "Geo Intelligence",
      "Patient Relations",
    ],
    Receptionist: [
      "Home",
      "Dashboard",
      "Patients",
      "Doctors",
      "Geo Intelligence",
      "Billing",
      "Patient Relations",
    ],
    Doctor: [
      "Home",
      "Dashboard",
      "Patients",
      "Prescription OCR",
      "AI Clinical Assistant",
      "Clinical AI",
      "Geo Intelligence",
      "Laboratory",
      "Patient Relations",
    ],
    Admin: [
      "Home",
      "Dashboard",
      "Patients",
      "Doctors",
      "Pharmacy",
      "AI Clinical Assistant",
      "Geo Intelligence",
      "Prescription OCR",
      "Clinical AI",
      "Billing",
      "Laboratory",
      "Staff",
      "Patient Relations",
    ],
    Hospital: [
      "Home",
      "Dashboard",
      "Patients",
      "Doctors",
      "Pharmacy",
      "AI Clinical Assistant",
      "Geo Intelligence",
      "Prescription OCR",
      "Clinical AI",
      "Billing",
      "Laboratory",
      "Staff",
      "Patient Relations",
    ],
  };

  const navLinks = roleLinks[role] || roleLinks.Admin;
  const maxPrimaryDesktop = 6;
  const primaryLinks =
    navLinks.length > maxPrimaryDesktop
      ? navLinks.slice(0, maxPrimaryDesktop)
      : navLinks;
  const overflowLinks =
    navLinks.length > maxPrimaryDesktop
      ? navLinks.slice(maxPrimaryDesktop)
      : [];
  const isOverflowActive = overflowLinks.includes(page);

  useEffect(() => {
    function handleOutsideClick(e) {
      if (moreRef.current && !moreRef.current.contains(e.target)) {
        setMoreOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target)) {
        setProfileOpen(false);
      }
    }
    function handleEscape(e) {
      if (e.key === "Escape") {
        setMoreOpen(false);
        setProfileOpen(false);
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const handleNavigate = (item) => {
    setPage(item);
    setMenuOpen(false);
    setMoreOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 rounded-t-[26px] border-b border-white/70 dark:border-slate-700/50 bg-white/55 dark:bg-slate-900/65 backdrop-blur-xl">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 sm:h-[70px] flex items-center justify-between gap-4">
        {/* Brand Lockup */}
        <button
          type="button"
          onClick={() => handleNavigate("Home")}
          className="flex items-center gap-3 group shrink-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 rounded-xl"
        >
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#5daeff] to-[#2589ff] flex items-center justify-center shadow-md shadow-primary-500/30 transition-transform duration-200 group-hover:scale-105">
            <svg
              className="w-5 h-5 text-white"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
            </svg>
          </div>
          <div className="leading-tight">
            <div className="text-[15px] sm:text-base font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              MediCare <span className="font-light text-primary-600 dark:text-primary-400">Pro</span>
            </div>
            <div className="text-[10px] font-medium tracking-[0.14em] uppercase text-slate-500 dark:text-slate-400 hidden sm:block whitespace-nowrap">
              Clinical Studio
            </div>
          </div>
        </button>

        {/* Center Single-Line Desktop Navigation */}
        <nav
          aria-label="Primary navigation"
          className="hidden lg:flex items-center gap-1 xl:gap-2 min-w-0"
        >
          {primaryLinks.map((item) => {
            const active = page === item;
            return (
              <button
                key={item}
                type="button"
                onClick={() => handleNavigate(item)}
                className={`relative px-3 py-2 text-[13px] font-medium whitespace-nowrap transition-colors rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 ${
                  active
                    ? "text-slate-900 dark:text-white font-semibold"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {item}
                <span
                  className={`absolute left-3 right-3 bottom-0.5 h-[2px] rounded-full bg-gradient-to-r from-[#5daeff] to-[#2589ff] transition-all duration-300 ${
                    active ? "opacity-100 scale-x-100" : "opacity-0 scale-x-0"
                  }`}
                />
              </button>
            );
          })}

          {overflowLinks.length > 0 && (
            <div className="relative" ref={moreRef}>
              <button
                type="button"
                onClick={() => setMoreOpen((prev) => !prev)}
                aria-expanded={moreOpen}
                className={`relative inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium whitespace-nowrap rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 ${
                  isOverflowActive
                    ? "text-slate-900 dark:text-white font-semibold"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <span>{isOverflowActive ? page : "More"}</span>
                <ChevronDown
                  size={14}
                  className={`transition-transform duration-200 ${moreOpen ? "rotate-180" : ""}`}
                />
                <span
                  className={`absolute left-3 right-3 bottom-0.5 h-[2px] rounded-full bg-gradient-to-r from-[#5daeff] to-[#2589ff] transition-all duration-300 ${
                    isOverflowActive ? "opacity-100 scale-x-100" : "opacity-0 scale-x-0"
                  }`}
                />
              </button>

              {moreOpen && (
                <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-white/90 dark:border-slate-700/80 shadow-lift p-1.5 z-50 animate-slide-up">
                  {overflowLinks.map((item) => {
                    const active = page === item;
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => handleNavigate(item)}
                        className={`w-full text-left px-3.5 py-2 rounded-xl text-[13px] font-medium transition-colors flex items-center justify-between ${
                          active
                            ? "bg-primary-50 dark:bg-primary-500/20 text-primary-700 dark:text-primary-300 font-semibold"
                            : "text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/80"
                        }`}
                      >
                        <span>{item}</span>
                        {active && (
                          <span className="w-1.5 h-1.5 rounded-full bg-primary-500" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Right Controls */}
        <div className="hidden lg:flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
            title={darkMode ? "Light mode" : "Dark mode"}
            className="w-9 h-9 rounded-full flex items-center justify-center bg-white/75 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-600 dark:text-amber-300 hover:bg-white dark:hover:bg-slate-700 transition-all shadow-soft"
          >
            {darkMode ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          {/* Profile & Role Menu */}
          <div className="relative" ref={profileRef}>
            <button
              type="button"
              onClick={() => setProfileOpen((prev) => !prev)}
              aria-expanded={profileOpen}
              className="inline-flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-full bg-white/75 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 transition-all shadow-soft"
            >
              <span className="w-6 h-6 rounded-full bg-gradient-to-br from-[#5daeff] to-[#2589ff] text-white text-[11px] font-semibold flex items-center justify-center">
                {(user?.name || "M").charAt(0).toUpperCase()}
              </span>
              <span className="text-xs font-semibold max-w-[100px] truncate">
                {role}
              </span>
              <ChevronDown size={13} className="text-slate-400" />
            </button>

            {profileOpen && (
              <div className="absolute right-0 mt-2 w-56 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-white/90 dark:border-slate-700/80 shadow-lift p-2 z-50 animate-slide-up">
                <div className="px-3 py-2.5 border-b border-slate-200/70 dark:border-slate-700/60">
                  <div className="flex items-center gap-2">
                    <User size={14} className="text-primary-500 shrink-0" />
                    <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {user?.name || "Mani"}
                    </p>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Role: {role}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onLogout();
                  }}
                  className="w-full mt-1.5 px-3 py-2 rounded-xl text-left text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 flex items-center gap-2 transition-colors"
                >
                  <LogOut size={14} />
                  Sign Out
                </button>
              </div>
            )}
          </div>

          {/* Pure-White Signature Pill CTA */}
          <button
            type="button"
            onClick={() => handleNavigate("Dashboard")}
            className="pill-white px-4 py-2 rounded-full text-[13px] font-semibold whitespace-nowrap border border-white/95 dark:bg-white dark:text-slate-900"
          >
            Book Appointment
          </button>
        </div>

        {/* Mobile Controls */}
        <div className="lg:hidden flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
            className="w-9 h-9 rounded-full flex items-center justify-center bg-white/75 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-700 dark:text-amber-300"
          >
            {darkMode ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            className="w-9 h-9 rounded-full flex items-center justify-center bg-white/75 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-900 dark:text-white"
          >
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {menuOpen && (
        <div className="lg:hidden px-4 pb-5 pt-2 border-t border-white/60 dark:border-slate-700/50 bg-white/90 dark:bg-slate-900/95 backdrop-blur-xl animate-fade-in">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 mb-4">
            {navLinks.map((item) => {
              const active = page === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => handleNavigate(item)}
                  className={`px-3 py-2.5 rounded-xl text-xs font-semibold text-left transition-all ${
                    active
                      ? "aura-btn-primary text-white"
                      : "bg-white/70 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border border-slate-200/70 dark:border-slate-700/60"
                  }`}
                >
                  {item}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-200/70 dark:border-slate-700/60">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                {user?.name || "Mani"}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Role: {role}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="px-4 py-2 rounded-full text-xs font-semibold aura-btn-emergency flex items-center gap-1.5"
            >
              <LogOut size={13} />
              Sign Out
            </button>
          </div>
        </div>
      )}
    </header>
  );
}