// src/pages/HomePage.jsx
// Faithful AURA MED 4-Slide Frosted-Glass Healthcare Studio integrated with MediCare Pro workflows.
import { useState, useEffect, useRef } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Brain,
  Calendar,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  HeartPulse,
  ImagePlus,
  MapPin,
  PhoneCall,
  ScanLine,
  ShieldAlert,
  Sparkles,
  Stethoscope,
} from "lucide-react";
import { generateToken } from "../utils/tokenGenerator";

import anatomy3dImg from "../assets/images/aura_anatomy_3d_1796220848396.jpg";
import drVanceImg from "../assets/images/doctor_cardiology_vance_1796220848208.jpg";
import drChenImg from "../assets/images/doctor_neurology_chen_1796220850353.jpg";
import drLindqvistImg from "../assets/images/doctor_robotic_lindqvist_1796220851133.jpg";
import drOkaforImg from "../assets/images/doctor_oncology_okafor_1796220851592.jpg";

const SLIDES = [
  { id: 0, code: "01", label: "Overview" },
  { id: 1, code: "02", label: "Departments" },
  { id: 2, code: "03", label: "AI Diagnostics" },
  { id: 3, code: "04", label: "Appointments" },
];

const DEPARTMENTS = [
  {
    id: "cardiology",
    name: "Cardiology",
    tagline: "Structural Heart & Interventional Care",
    doctor: "Dr. Elena Vance, MD",
    role: "Chief of Cardiology",
    image: drVanceImg,
    initials: "EV",
    metrics: [
      { label: "3D Echo Suites", value: "6 Active" },
      { label: "Cath Lab Response", value: "< 18 min" },
      { label: "Lead Specialists", value: "14 MDs" },
    ],
    procedures: [
      "3D Transesophageal Echocardiography",
      "Robotic Mitral Valve Repair",
      "Coronary Physiology & Fractional Flow",
    ],
    camera: { x: 0, y: -12, scale: 1.18 },
    organKey: "heart",
  },
  {
    id: "neurology",
    name: "Neurology",
    tagline: "High-Resolution Neural & Stroke Mapping",
    doctor: "Dr. Marcus Chen, MD PhD",
    role: "Director of Neuro-Diagnostics",
    image: drChenImg,
    initials: "MC",
    metrics: [
      { label: "3T Functional MRI", value: "4 Units" },
      { label: "Neuro-ICU Beds", value: "24 Beds" },
      { label: "Lead Specialists", value: "11 MDs" },
    ],
    procedures: [
      "Quantitative EEG & Seizure Localization",
      "Endovascular Neuro-Intervention",
      "Deep Brain Stimulation Planning",
    ],
    camera: { x: 8, y: 68, scale: 1.24 },
    organKey: "brain",
  },
  {
    id: "robotic",
    name: "Robotic Surgery",
    tagline: "Sub-Millimeter Minimally Invasive Suites",
    doctor: "Dr. Astrid Lindqvist, MD",
    role: "Lead Robotic Thoracic Surgeon",
    image: drLindqvistImg,
    initials: "AL",
    metrics: [
      { label: "Robotic ORs", value: "5 Suites" },
      { label: "Avg Recovery Reduction", value: "-42%" },
      { label: "Surgical Team", value: "18 MDs" },
    ],
    procedures: [
      "Thoracoscopic Robotic Lobectomy",
      "3D Pre-Operative Anatomical Simulation",
      "Haptic Micro-Vascular Anastomosis",
    ],
    camera: { x: -10, y: -24, scale: 1.14 },
    organKey: "vascular",
  },
  {
    id: "oncology",
    name: "Oncology",
    tagline: "Genomic Precision Tumor Care",
    doctor: "Dr. Amara Okafor, MD",
    role: "Chair of Precision Oncology",
    image: drOkaforImg,
    initials: "AO",
    metrics: [
      { label: "Tumor Board Panels", value: "Daily" },
      { label: "Targeted Protocols", value: "60+" },
      { label: "Lead Specialists", value: "16 MDs" },
    ],
    procedures: [
      "Liquid Biopsy Molecular Profiling",
      "Image-Guided Stereotactic Radiotherapy",
      "Immunotherapy Infusion Coordination",
    ],
    camera: { x: 4, y: -6, scale: 1.08 },
    organKey: "heart",
  },
];

const ORGANS = {
  heart: {
    key: "heart",
    label: "Cardiac Core",
    shortLabel: "Heart · Cardiac",
    signalName: "Lead II ECG Preview",
    rate: "72 BPM",
    readiness: "Sinus Rhythm Pattern",
    summary:
      "Interactive cardiac waveform demonstration paired with MediCare Pro's clinical triage and Cardiology referral workflows.",
    pin: { top: "53%", left: "54%" },
    camera: { x: -6, y: -16, scale: 1.22 },
    color: "#2589ff",
    biomarkers: [
      { name: "Resting Rate Reference", current: "60–100 bpm", status: "Reference" },
      { name: "PR Interval Band", current: "120–200 ms", status: "Reference" },
      { name: "QTc Screening Window", current: "< 440 ms", status: "Reference" },
    ],
  },
  brain: {
    key: "brain",
    label: "Neural Pathways",
    shortLabel: "Brain · Neural",
    signalName: "Alpha-Theta EEG Preview",
    rate: "10.4 Hz",
    readiness: "Cortical Symmetry View",
    summary:
      "Illustrative neural rhythm visualization synced with Neurology department diagnostics and lab reporting.",
    pin: { top: "17%", left: "51%" },
    camera: { x: 4, y: 74, scale: 1.28 },
    color: "#0284c7",
    biomarkers: [
      { name: "Alpha Dominant Band", current: "8–12 Hz", status: "Reference" },
      { name: "Hemispheric Balance", current: "Symmetric", status: "Reference" },
      { name: "Artifact Rejection", current: "Enabled", status: "Preview" },
    ],
  },
  vascular: {
    key: "vascular",
    label: "Thoracic Vascular",
    shortLabel: "Vascular · Thoracic",
    signalName: "Arterial Pulse Preview",
    rate: "98% SpO₂",
    readiness: "Perfusion Wave Demo",
    summary:
      "Plethysmographic pulse contour illustration linked to thoracic surgical planning and real-time Clinical AI safety checks.",
    pin: { top: "43%", left: "44%" },
    camera: { x: 14, y: 6, scale: 1.18 },
    color: "#0ea5e9",
    biomarkers: [
      { name: "Dicrotic Notch Profile", current: "Clear", status: "Reference" },
      { name: "Perfusion Index Band", current: "1.4–5.0%", status: "Reference" },
      { name: "Oxygenation Reference", current: "95–100%", status: "Reference" },
    ],
  },
};

const TIME_SLOTS = ["09:00 AM", "10:30 AM", "12:00 PM", "02:30 PM", "04:15 PM", "05:30 PM"];

function generateWaveformPath(organKey, phase) {
  const width = 360;
  const midY = 38;
  const points = [];

  for (let x = 0; x <= width; x += 3) {
    const t = (x / width) * Math.PI * 4 + phase;
    let y = midY;

    if (organKey === "heart") {
      const cycle = ((x / 90 + phase * 0.25) % 1 + 1) % 1;
      if (cycle > 0.12 && cycle < 0.2) {
        y -= Math.sin(((cycle - 0.12) / 0.08) * Math.PI) * 5;
      } else if (cycle >= 0.26 && cycle < 0.3) {
        y += 5;
      } else if (cycle >= 0.3 && cycle < 0.35) {
        y -= Math.sin(((cycle - 0.3) / 0.05) * Math.PI) * 28;
      } else if (cycle >= 0.35 && cycle < 0.39) {
        y += 10;
      } else if (cycle >= 0.5 && cycle < 0.66) {
        y -= Math.sin(((cycle - 0.5) / 0.16) * Math.PI) * 9;
      }
    } else if (organKey === "brain") {
      y -= Math.sin(t * 2.4) * 10 + Math.cos(t * 5.2) * 5 + Math.sin(t * 1.1) * 4;
    } else {
      const cycle = ((x / 100 + phase * 0.22) % 1 + 1) % 1;
      if (cycle < 0.28) {
        y -= Math.sin((cycle / 0.28) * (Math.PI / 2)) * 22;
      } else if (cycle < 0.45) {
        y -= 22 - ((cycle - 0.28) / 0.17) * 11;
      } else if (cycle < 0.58) {
        y -= 11 + Math.sin(((cycle - 0.45) / 0.13) * Math.PI) * 4;
      } else {
        y -= 11 * (1 - (cycle - 0.58) / 0.42);
      }
    }

    points.push(`${x === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
  }

  return points.join(" ");
}

export default function HomePage({
  setPage,
  appointments = [],
  setAppointments,
  addToast,
}) {
  const [activeSlide, setActiveSlide] = useState(0);
  const [selectedDeptId, setSelectedDeptId] = useState("cardiology");
  const [selectedOrgan, setSelectedOrgan] = useState("heart");
  const [showBiomarkers, setShowBiomarkers] = useState(false);
  const [scanActive, setScanActive] = useState(true);
  const [customAnatomyUrl, setCustomAnatomyUrl] = useState(null);
  const [anatomyLoadError, setAnatomyLoadError] = useState(false);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [wavePhase, setWavePhase] = useState(0);

  // Slide 04 Appointment Form State (wired to real MediCare Pro appointments state)
  const [bookingForm, setBookingForm] = useState({
    patient: "",
    age: "32",
    phone: "",
    department: "Cardiology",
    date: new Date(Date.now() + 86400000).toISOString().split("T")[0],
    time: "10:30 AM",
    symptoms: "",
  });
  const [lastBookedToken, setLastBookedToken] = useState(null);

  const fileInputRef = useRef(null);
  const touchStartX = useRef(null);

  const activeDept =
    DEPARTMENTS.find((d) => d.id === selectedDeptId) || DEPARTMENTS[0];
  const activeOrgan = ORGANS[selectedOrgan] || ORGANS.heart;

  // Smooth SVG biometric waveform animation (only on Slide 03, respects reduced motion)
  useEffect(() => {
    if (activeSlide !== 2) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (prefersReduced) return;

    let frameId;
    let lastTs = performance.now();
    const tick = (now) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      setWavePhase((prev) => (prev + dt * 2.1) % (Math.PI * 20));
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [activeSlide]);

  // Keyboard navigation Left/Right when not typing in form fields
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "ArrowRight") {
        setActiveSlide((s) => Math.min(SLIDES.length - 1, s + 1));
      } else if (e.key === "ArrowLeft") {
        setActiveSlide((s) => Math.max(0, s - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Revoke object URL on unmount if user loaded a custom 3D render
  useEffect(() => {
    return () => {
      if (customAnatomyUrl) URL.revokeObjectURL(customAnatomyUrl);
    };
  }, [customAnatomyUrl]);

  const handleStageMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    setParallax({ x: nx * 10, y: ny * 8 });
  };

  const handleStageMouseLeave = () => setParallax({ x: 0, y: 0 });

  const handleCustomAnatomyFile = (file) => {
    if (!file || !file.type.startsWith("image/")) {
      addToast?.(
        "Unsupported file",
        "Please select a PNG, JPG, or WEBP 3D render image.",
        "error"
      );
      return;
    }
    if (customAnatomyUrl) URL.revokeObjectURL(customAnatomyUrl);
    const nextUrl = URL.createObjectURL(file);
    setCustomAnatomyUrl(nextUrl);
    setAnatomyLoadError(false);
    addToast?.(
      "3D render loaded",
      `Displaying "${file.name}" on the anatomy stage.`,
      "success"
    );
  };

  // Compute camera transform for the persistent 3D anatomy visual stage
  const getCameraTransform = () => {
    let base = { x: 0, y: 0, scale: 1.03 };
    if (activeSlide === 1) base = activeDept.camera;
    else if (activeSlide === 2) base = activeOrgan.camera;
    else if (activeSlide === 3) base = { x: 18, y: -6, scale: 0.96 };

    const tx = base.x + parallax.x;
    const ty = base.y + parallax.y;
    return `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${base.scale})`;
  };

  const handleSelectHotspot = (organKey) => {
    setSelectedOrgan(organKey);
    if (activeSlide !== 2) setActiveSlide(2);
  };

  const handleDownloadSampleSummary = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      source: "MediCare Pro 3D Visual Preview (Illustrative Reference Only)",
      selectedRegion: activeOrgan.label,
      waveformPreview: activeOrgan.signalName,
      referenceMetrics: activeOrgan.biomarkers,
      notice:
        "This download contains illustrative reference values from the 3D studio preview and is not a patient diagnostic report.",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `medicare-3d-preview-${activeOrgan.key}.json`;
    a.click();
    URL.revokeObjectURL(url);
    addToast?.(
      "Reference summary exported",
      "Illustrative 3D studio preview JSON downloaded.",
      "info"
    );
  };

  const handleBookConsultation = (e) => {
    e.preventDefault();
    const name = bookingForm.patient.trim();
    const phoneDigits = bookingForm.phone.replace(/\D/g, "");
    if (!name) {
      addToast?.("Patient name required", "Please enter full patient name.", "error");
      return;
    }
    if (phoneDigits.length !== 10) {
      addToast?.(
        "Valid phone required",
        "Please enter a 10-digit contact number.",
        "error"
      );
      return;
    }
    const matchedDept =
      DEPARTMENTS.find((d) => d.name === bookingForm.department) || DEPARTMENTS[0];
    const token = generateToken();
    const newAppt = {
      id: `${Date.now()}-${Math.random()}`,
      token,
      patient: name,
      age: Number(bookingForm.age) || 30,
      phone: phoneDigits,
      symptoms:
        bookingForm.symptoms.trim() || `${bookingForm.department} consultation`,
      date: bookingForm.date,
      time: bookingForm.time,
      doctor: matchedDept.doctor,
      spec: matchedDept.name,
      status: "Confirmed",
      bookedAt: new Date().toISOString(),
    };

    if (typeof setAppointments === "function") {
      setAppointments((prev) => [newAppt, ...prev]);
    }
    setLastBookedToken(token);
    addToast?.(
      "Consultation scheduled",
      `Token ${token} added to your MediCare Pro Dashboard queue.`,
      "success"
    );
    setBookingForm((prev) => ({ ...prev, patient: "", phone: "", symptoms: "" }));
  };

  const handleEmergencyDispatch = () => {
    addToast?.(
      "24/7 Rapid Response Desk",
      "Emergency triage line: +1 (800) 555-0199. Ambulance bay & Trauma Pavilion Wing A active.",
      "info"
    );
  };

  const navigateModule = (target) => {
    if (typeof setPage === "function") {
      setPage(target);
    } else {
      window.dispatchEvent(new CustomEvent("navigate", { detail: target }));
    }
  };

  const progressPct = ((activeSlide + 1) / SLIDES.length) * 100;

  return (
    <div
      className="flex-1 flex flex-col justify-between relative overflow-hidden rounded-b-[26px]"
      onTouchStart={(e) => {
        touchStartX.current = e.touches?.[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return;
        const dx = (e.changedTouches?.[0]?.clientX ?? 0) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(dx) > 65) {
          if (dx < 0) setActiveSlide((s) => Math.min(SLIDES.length - 1, s + 1));
          else setActiveSlide((s) => Math.max(0, s - 1));
        }
      }}
    >
      {/* Main Studio Stage Grid */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-4 px-5 sm:px-8 lg:px-12 pt-6 pb-4 items-center relative">
        {/* Left / Primary Slide Content Column */}
        <div className="lg:col-span-7 xl:col-span-7 relative z-20 flex flex-col justify-center min-h-[430px] lg:min-h-[540px]">
          {/* SLIDE 01 — OVERVIEW */}
          {activeSlide === 0 && (
            <div className="space-y-6 animate-fade-in max-w-2xl">
              {/* Overlapping Patient Avatars + Metric Pill */}
              <div className="inline-flex items-center gap-3.5 px-3.5 py-2 rounded-full bg-white/75 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700/70 shadow-soft">
                <div className="flex -space-x-2.5">
                  {[
                    { img: drVanceImg, alt: "Cardiology specialist" },
                    { img: drChenImg, alt: "Neurology specialist" },
                    { img: drOkaforImg, alt: "Oncology specialist" },
                  ].map((av) => (
                    <img
                      key={av.alt}
                      src={av.img}
                      alt={av.alt}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-full object-cover object-top ring-2 ring-white dark:ring-slate-900"
                    />
                  ))}
                </div>
                <div className="pr-1.5">
                  <span className="text-xs font-semibold tracking-wider uppercase text-primary-600 dark:text-primary-400 tabular-nums">
                    +10K PATIENTS
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 ml-2 hidden sm:inline">
                    Precision Clinical Network
                  </span>
                </div>
              </div>

              {/* Editorial Weight-300 Hero Display Headline */}
              <h1 className="text-4xl sm:text-5xl xl:text-[58px] font-light text-slate-900 dark:text-white tracking-[-0.03em] leading-[1.08]">
                Next-Gen Precision Care with{" "}
                <span className="font-medium bg-gradient-to-r from-[#2589ff] to-[#5daeff] bg-clip-text text-transparent">
                  3D Diagnostics
                </span>
              </h1>

              <p className="text-[15px] sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                Explore anatomical imaging, coordinate specialist consultations,
                verify prescription OCR documents, and run clinician-supervised
                safety checks inside one unified hospital platform.
              </p>

              {/* Signature White Pill + Circular Sky-Blue Diagonal Arrow CTA */}
              <div className="flex flex-wrap items-center gap-3.5 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveSlide(1)}
                  className="pill-white px-7 py-4 rounded-full text-sm font-semibold border border-white/95 inline-flex items-center gap-2.5"
                >
                  <span>Explore Departments</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSlide(1)}
                  aria-label="Go to Departments"
                  className="circle-arrow-btn w-14 h-14 rounded-full flex items-center justify-center shrink-0"
                >
                  <ArrowUpRight size={22} strokeWidth={2.2} />
                </button>
                <button
                  type="button"
                  onClick={() => navigateModule("Dashboard")}
                  className="ml-1 px-4 py-2.5 rounded-full text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 hover:text-primary-600 dark:hover:text-primary-300 hover:bg-white/60 dark:hover:bg-slate-800/60 transition-colors"
                >
                  Open Executive Dashboard →
                </button>
              </div>

              {/* Live Operational Shortcuts */}
              <div className="grid grid-cols-3 gap-3 pt-4 max-w-lg">
                {[
                  {
                    label: "Active Queue",
                    value: `${appointments.length}`,
                    action: () => navigateModule("Dashboard"),
                  },
                  {
                    label: "Prescription OCR",
                    value: "Intake",
                    action: () => navigateModule("Prescription OCR"),
                  },
                  {
                    label: "Clinical AI",
                    value: "Advisory",
                    action: () => navigateModule("Clinical AI"),
                  },
                ].map((stat) => (
                  <button
                    key={stat.label}
                    type="button"
                    onClick={stat.action}
                    className="frost-panel frost-panel-interactive rounded-2xl px-4 py-3 text-left"
                  >
                    <p className="text-lg font-semibold text-slate-900 dark:text-white tabular-nums">
                      {stat.value}
                    </p>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {stat.label}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* SLIDE 02 — DEPARTMENTS */}
          {activeSlide === 1 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.15em] text-primary-600 dark:text-primary-400 mb-1.5">
                  02 · Centers of Excellence
                </p>
                <h2 className="text-3xl sm:text-4xl font-light text-slate-900 dark:text-white tracking-[-0.03em] leading-tight">
                  Specialized Clinical Centers
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                {/* Left 5 cols: Department Selector Pills */}
                <div className="md:col-span-5 space-y-2.5">
                  {DEPARTMENTS.map((dept) => {
                    const isSelected = dept.id === activeDept.id;
                    return (
                      <button
                        key={dept.id}
                        type="button"
                        onClick={() => {
                          setSelectedDeptId(dept.id);
                          setSelectedOrgan(dept.organKey);
                        }}
                        className={`selector-pill w-full px-4 py-3.5 rounded-2xl text-left flex items-center justify-between gap-3 ${
                          isSelected ? "active" : ""
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            {dept.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {dept.tagline}
                          </p>
                        </div>
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 transition-colors ${
                            isSelected ? "bg-primary-500" : "bg-slate-300 dark:bg-slate-600"
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Right 7 cols: Floating Frosted Specialist Detail Card */}
                <div className="md:col-span-7 frost-panel rounded-3xl p-5 space-y-4">
                  <div className="flex items-center gap-3.5">
                    <img
                      src={activeDept.image}
                      alt={activeDept.doctor}
                      referrerPolicy="no-referrer"
                      className="w-14 h-14 rounded-2xl object-cover object-top ring-2 ring-white dark:ring-slate-700 shadow-soft shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-base font-semibold text-slate-900 dark:text-white truncate">
                        {activeDept.doctor}
                      </p>
                      <p className="text-xs font-medium text-primary-600 dark:text-primary-400">
                        {activeDept.role}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {activeDept.name} Pavilion
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {activeDept.metrics.map((m) => (
                      <div
                        key={m.label}
                        className="rounded-xl bg-white/75 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-700/60 p-2.5 text-center"
                      >
                        <p className="text-sm font-semibold text-slate-900 dark:text-white tabular-nums">
                          {m.value}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 leading-tight">
                          {m.label}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                      Key Procedures
                    </p>
                    <ul className="space-y-1.5">
                      {activeDept.procedures.map((proc) => (
                        <li
                          key={proc}
                          className="text-xs text-slate-700 dark:text-slate-200 flex items-center gap-2"
                        >
                          <CheckCircle2
                            size={13}
                            className="text-primary-500 shrink-0"
                          />
                          <span>{proc}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setBookingForm((prev) => ({
                          ...prev,
                          department: activeDept.name,
                        }));
                        setActiveSlide(3);
                      }}
                      className="aura-btn-primary px-4 py-2.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <span>Schedule Consultation</span>
                      <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateModule("Doctors")}
                      className="px-3.5 py-2 rounded-full text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-slate-800/75 transition-colors"
                    >
                      Full Doctors Directory
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SLIDE 03 — AI DIAGNOSTICS */}
          {activeSlide === 2 && (
            <div className="space-y-5 animate-fade-in max-w-2xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.15em] text-primary-600 dark:text-primary-400 mb-1">
                    03 · Interactive 3D Diagnostics
                  </p>
                  <h2 className="text-3xl sm:text-4xl font-light text-slate-900 dark:text-white tracking-[-0.03em] leading-tight">
                    Biometric & Clinical AI Suite
                  </h2>
                </div>
                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-primary-50 dark:bg-primary-500/15 text-primary-700 dark:text-primary-300 border border-primary-200/80 dark:border-primary-500/30">
                  Interactive Visual Preview
                </span>
              </div>

              {/* Organ Selector Pills (Synced Bidirectionally with 3D Stage Pins) */}
              <div className="flex flex-wrap gap-2">
                {Object.values(ORGANS).map((org) => {
                  const active = org.key === selectedOrgan;
                  return (
                    <button
                      key={org.key}
                      type="button"
                      onClick={() => setSelectedOrgan(org.key)}
                      className={`selector-pill px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 ${
                        active
                          ? "active text-primary-700 dark:text-primary-300"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      {org.key === "heart" ? (
                        <HeartPulse size={14} />
                      ) : org.key === "brain" ? (
                        <Brain size={14} />
                      ) : (
                        <Activity size={14} />
                      )}
                      <span>{org.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setScanActive((v) => !v)}
                  className="px-3.5 py-2 rounded-full text-xs font-semibold bg-white/65 dark:bg-slate-800/70 border border-white/90 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-primary-600"
                >
                  {scanActive ? "Pause Scan Beam" : "Enable Scan Beam"}
                </button>
              </div>

              {/* Live Animated SVG Waveform Panel */}
              <div className="frost-panel rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {activeOrgan.signalName}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {activeOrgan.readiness} · Illustrative waveform (click 3D pins to switch)
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xl font-semibold text-primary-600 dark:text-primary-400 font-mono tabular-nums">
                      {activeOrgan.rate}
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-slate-950/[0.035] dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-700/60 p-3 overflow-hidden">
                  <svg
                    viewBox="0 0 360 76"
                    className="w-full h-20"
                    role="img"
                    aria-label={`${activeOrgan.signalName} visual trace`}
                  >
                    <defs>
                      <linearGradient id="auraWaveStroke" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.3" />
                        <stop offset="55%" stopColor={activeOrgan.color} stopOpacity="1" />
                        <stop offset="100%" stopColor="#2589ff" stopOpacity="0.9" />
                      </linearGradient>
                    </defs>
                    {[19, 38, 57].map((y) => (
                      <line
                        key={y}
                        x1="0"
                        y1={y}
                        x2="360"
                        y2={y}
                        stroke="currentColor"
                        className="text-slate-300/60 dark:text-slate-700/50"
                        strokeWidth="0.6"
                        strokeDasharray="3 4"
                      />
                    ))}
                    <path
                      d={generateWaveformPath(activeOrgan.key, wavePhase)}
                      fill="none"
                      stroke="url(#auraWaveStroke)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {activeOrgan.summary}
                </p>

                {/* Expandable Biomarker Reference Toggle */}
                {showBiomarkers && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 animate-fade-in">
                    {activeOrgan.biomarkers.map((bm) => (
                      <div
                        key={bm.name}
                        className="rounded-xl bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/60 p-2.5"
                      >
                        <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                          {bm.name}
                        </p>
                        <p className="text-xs font-semibold text-slate-900 dark:text-white font-mono mt-0.5 tabular-nums">
                          {bm.current}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => navigateModule("Clinical AI")}
                    className="aura-btn-primary px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Stethoscope size={14} />
                    <span>Open Clinical AI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateModule("Prescription OCR")}
                    className="pill-white px-4 py-2 rounded-full text-xs font-semibold border border-white/95 inline-flex items-center gap-1.5"
                  >
                    <ScanLine size={14} />
                    <span>Prescription OCR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBiomarkers((v) => !v)}
                    className="px-3 py-2 rounded-full text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    {showBiomarkers ? "Hide References" : "Reference Ranges"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSampleSummary}
                    className="px-3 py-2 rounded-full text-xs font-semibold text-primary-600 dark:text-primary-400 hover:bg-primary-50/70 dark:hover:bg-primary-500/15 inline-flex items-center gap-1 transition-colors"
                  >
                    <Download size={13} />
                    <span>Sample JSON</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* SLIDE 04 — APPOINTMENTS & 24/7 EMERGENCY HUB */}
          {activeSlide === 3 && (
            <div className="space-y-4 animate-fade-in">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.15em] text-primary-600 dark:text-primary-400 mb-1">
                  04 · Scheduling & Rapid Response
                </p>
                <h2 className="text-3xl sm:text-4xl font-light text-slate-900 dark:text-white tracking-[-0.03em] leading-tight">
                  Book a Consultation
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-stretch">
                {/* Left 7 cols: Real Appointment Booking Form */}
                <form
                  onSubmit={handleBookConsultation}
                  className="md:col-span-7 frost-panel rounded-3xl p-5 space-y-3.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Patient Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={bookingForm.patient}
                        onChange={(e) =>
                          setBookingForm((p) => ({ ...p, patient: e.target.value }))
                        }
                        placeholder="e.g., Asha Rao"
                        className="aura-input w-full px-3.5 py-2 rounded-xl text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Phone (10 digits)
                      </label>
                      <input
                        type="tel"
                        required
                        value={bookingForm.phone}
                        onChange={(e) =>
                          setBookingForm((p) => ({ ...p, phone: e.target.value }))
                        }
                        placeholder="9876543210"
                        className="aura-input w-full px-3.5 py-2 rounded-xl text-sm font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Department
                      </label>
                      <select
                        value={bookingForm.department}
                        onChange={(e) =>
                          setBookingForm((p) => ({
                            ...p,
                            department: e.target.value,
                          }))
                        }
                        className="aura-input w-full px-3.5 py-2 rounded-xl text-sm"
                      >
                        {DEPARTMENTS.map((d) => (
                          <option key={d.id} value={d.name}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Preferred Date
                      </label>
                      <input
                        type="date"
                        required
                        value={bookingForm.date}
                        onChange={(e) =>
                          setBookingForm((p) => ({ ...p, date: e.target.value }))
                        }
                        className="aura-input w-full px-3.5 py-2 rounded-xl text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                      Available Slots
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {TIME_SLOTS.map((slot) => (
                        <button
                          key={slot}
                          type="button"
                          onClick={() =>
                            setBookingForm((p) => ({ ...p, time: slot }))
                          }
                          className={`slot-pill py-1.5 px-2 rounded-xl text-[11px] font-semibold tabular-nums ${
                            bookingForm.time === slot ? "selected" : "text-slate-700"
                          }`}
                        >
                          {slot}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <button
                      type="submit"
                      className="aura-btn-primary px-5 py-2.5 rounded-full text-xs font-semibold inline-flex items-center gap-2"
                    >
                      <Calendar size={14} />
                      <span>Confirm Consultation</span>
                    </button>
                    {lastBookedToken && (
                      <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 font-mono">
                        Token: {lastBookedToken}
                      </span>
                    )}
                  </div>
                </form>

                {/* Right 5 cols: 24/7 Emergency & Clinical Hub */}
                <div className="md:col-span-5 frost-panel rounded-3xl p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-3">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                      <ShieldAlert size={13} />
                      <span>24/7 Emergency Pavilion</span>
                    </div>
                    <h3 className="text-lg font-semibold text-slate-900 dark:text-white leading-snug">
                      Immediate Clinical Triage
                    </h3>
                    <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
                      <p className="flex items-center gap-2">
                        <MapPin size={14} className="text-primary-500 shrink-0" />
                        <span>MediCare Pro Pavilion, Wing A · Level 1</span>
                      </p>
                      <p className="flex items-center gap-2">
                        <Clock size={14} className="text-primary-500 shrink-0" />
                        <span>Trauma & Cardiac Bay Open 24/7</span>
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={handleEmergencyDispatch}
                      className="aura-btn-emergency w-full py-2.5 px-4 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-2"
                    >
                      <PhoneCall size={14} />
                      <span>24/7 Rapid Response</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateModule("Dashboard")}
                      className="pill-white w-full py-2.5 px-4 rounded-full text-xs font-semibold border border-white/95"
                    >
                      View Appointment Queue ({appointments.length})
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Persistent Right 3D Glass Anatomy Visual Stage */}
        <div
          className="lg:col-span-5 xl:col-span-5 relative flex items-center justify-center min-h-[340px] sm:min-h-[420px] lg:min-h-[540px] select-none"
          onMouseMove={handleStageMouseMove}
          onMouseLeave={handleStageMouseLeave}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleCustomAnatomyFile(e.dataTransfer.files?.[0]);
          }}
        >
          {/* Ambient radial studio glow behind 3D anatomy */}
          <div className="absolute inset-6 rounded-full bg-radial from-white/70 via-primary-100/40 to-transparent blur-3xl pointer-events-none" />

          {/* Interactive 3D Anatomy Camera Container */}
          <div
            className="relative w-full max-w-[390px] sm:max-w-[430px] aspect-[3/4] rounded-[28px] overflow-hidden border border-white/75 dark:border-slate-700/60 bg-gradient-to-b from-[#e9f2fc] via-[#e2eefb] to-[#d8e8f8] dark:from-[#0e203d] dark:via-[#102546] dark:to-[#0c1b33] shadow-card"
          >
            <div
              className="w-full h-full relative"
              style={{
                transform: getCameraTransform(),
                transition: "transform 0.85s cubic-bezier(0.22, 1, 0.36, 1)",
                willChange: "transform",
              }}
            >
              {!anatomyLoadError ? (
                <img
                  src={customAnatomyUrl || anatomy3dImg}
                  alt="Translucent 3D frosted glass human anatomy model with illuminated cardiovascular core"
                  referrerPolicy="no-referrer"
                  onError={() => setAnatomyLoadError(true)}
                  className="w-full h-full object-cover object-center dark:opacity-90"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-primary-600">
                  <Cpu size={48} className="mb-3 opacity-60" />
                  <p className="text-xs font-semibold">3D Studio Visual Stage</p>
                </div>
              )}

              {/* Subtle lub-dub crimson-coral cardiac pulse glow */}
              <div
                className="anatomy-lubdub-glow"
                style={{ top: "53%", left: "54%" }}
              />

              {/* Holographic scan sweep (active on Slide 03 when enabled) */}
              {activeSlide === 2 && scanActive && (
                <div className="anatomy-scan-line" />
              )}

              {/* 3 Interactive Diagnostic Hotspot Pins */}
              {Object.values(ORGANS).map((organ) => {
                const isActive = selectedOrgan === organ.key;
                return (
                  <button
                    key={organ.key}
                    type="button"
                    onClick={() => handleSelectHotspot(organ.key)}
                    aria-label={`Inspect ${organ.label}`}
                    style={{ top: organ.pin.top, left: organ.pin.left }}
                    className="group/pin absolute -translate-x-1/2 -translate-y-1/2 z-20 focus:outline-none"
                  >
                    <span
                      className={`absolute inset-0 rounded-full ${
                        isActive ? "bg-primary-500/45 hotspot-ripple" : "bg-white/40"
                      }`}
                    />
                    <span
                      className={`relative flex items-center justify-center w-6 h-6 rounded-full border-2 transition-transform duration-200 group-hover/pin:scale-115 ${
                        isActive
                          ? "bg-primary-500 border-white shadow-lg shadow-primary-500/50 scale-110"
                          : "bg-white/90 border-primary-400 shadow-md"
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          isActive ? "bg-white" : "bg-primary-500"
                        }`}
                      />
                    </span>
                    <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 -top-9 px-2.5 py-1 rounded-full bg-slate-900/90 text-white text-[10px] font-semibold whitespace-nowrap opacity-0 group-hover/pin:opacity-100 group-focus-visible/pin:opacity-100 transition-opacity shadow-md">
                      {organ.shortLabel}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Subtle Top Overlay Tag + Custom Render Upload Trigger */}
            <div className="absolute top-3.5 left-3.5 right-3.5 flex items-center justify-between gap-2 z-20 pointer-events-none">
              <span className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/80 dark:bg-slate-900/80 backdrop-blur-md border border-white/90 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 shadow-soft">
                <Sparkles size={12} className="text-primary-500" />
                <span>{activeOrgan.label}</span>
              </span>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Load a custom 3D studio render image"
                className="pointer-events-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/80 dark:bg-slate-900/80 backdrop-blur-md border border-white/90 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-primary-600 transition-colors shadow-soft"
              >
                <ImagePlus size={12} />
                <span className="hidden sm:inline">Custom 3D</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  handleCustomAnatomyFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Slide Progress Bar & Controls */}
      <div className="px-5 sm:px-8 lg:px-12 py-4 border-t border-white/65 dark:border-slate-700/50 bg-white/40 dark:bg-slate-900/45 backdrop-blur-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Slide Stepper Indicators */}
          <div className="flex items-center gap-1.5 sm:gap-3 overflow-x-auto pb-0.5 sm:pb-0">
            {SLIDES.map((slide) => {
              const isActive = activeSlide === slide.id;
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => setActiveSlide(slide.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs whitespace-nowrap transition-all ${
                    isActive
                      ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-soft border border-white/90 dark:border-slate-700"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 font-medium"
                  }`}
                >
                  <span
                    className={`font-mono text-[11px] ${
                      isActive ? "text-primary-600 dark:text-primary-400" : "opacity-70"
                    }`}
                  >
                    {slide.code}
                  </span>
                  <span>{slide.label}</span>
                </button>
              );
            })}
          </div>

          {/* Progress Track + Prev / Next Buttons */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden md:block w-36 h-1.5 rounded-full bg-slate-300/60 dark:bg-slate-700/70 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#5daeff] to-[#2589ff] transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Previous slide"
                disabled={activeSlide === 0}
                onClick={() => setActiveSlide((s) => Math.max(0, s - 1))}
                className="w-9 h-9 rounded-full flex items-center justify-center bg-white/80 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-primary-300 disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-soft"
              >
                <ArrowLeft size={15} />
              </button>
              <button
                type="button"
                aria-label="Next slide"
                disabled={activeSlide === SLIDES.length - 1}
                onClick={() =>
                  setActiveSlide((s) => Math.min(SLIDES.length - 1, s + 1))
                }
                className="w-9 h-9 rounded-full flex items-center justify-center bg-white/80 dark:bg-slate-800/80 border border-white/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-primary-300 disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-soft"
              >
                <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}