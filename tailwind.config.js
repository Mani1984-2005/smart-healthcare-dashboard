// FILE PATH: tailwind.config.js
// MediCare Pro — AURA MED Frosted-Glass Healthcare Design System Configuration

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Primary — AURA MED Luminous Sky Blue
        primary: {
          50:  "#EFF7FF",
          100: "#DBEAFE",
          200: "#BFDBFE",
          300: "#8EC5FF",
          400: "#5DA9FF",
          500: "#3B93FF",
          600: "#2589FF",
          700: "#1D6CE0",
          800: "#1754B3",
          900: "#113D85",
        },
        // Accent — Clinical Warm Coral / Heartbeat Highlight
        accent: {
          50:  "#FFF1F2",
          100: "#FFE4E6",
          200: "#FECDD3",
          300: "#FDA4AF",
          400: "#FB7185",
          500: "#F43F5E",
          600: "#E11D48",
          700: "#BE123C",
        },
        // Neutral — Crisp Cool Architectural Slate
        neutral: {
          50:  "#F8FAFC",
          100: "#F1F5F9",
          200: "#E2E8F0",
          300: "#CBD5E1",
          400: "#94A3B8",
          500: "#64748B",
          600: "#475569",
          700: "#334155",
          800: "#1E293B",
          900: "#0F172A",
        },
        // Semantic clinical status colors
        success: {
          50:  "#ECFDF5",
          500: "#10B981",
          700: "#047857",
        },
        warning: {
          50:  "#FFFBEB",
          500: "#F59E0B",
          700: "#B45309",
        },
        error: {
          50:  "#FFF1F2",
          500: "#F43F5E",
          700: "#BE123C",
        },
        info: {
          50:  "#EFF7FF",
          500: "#3B93FF",
          700: "#1D6CE0",
        },
      },

      fontFamily: {
        sans: ['"Plus Jakarta Sans"', "-apple-system", "BlinkMacSystemFont", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "SFMono-Regular", "monospace"],
      },

      fontSize: {
        display: ["36px", { lineHeight: "1.1", fontWeight: "300", letterSpacing: "-0.03em" }],
        h1:      ["26px", { lineHeight: "1.2", fontWeight: "600", letterSpacing: "-0.02em" }],
        h2:      ["19px", { lineHeight: "1.3", fontWeight: "600", letterSpacing: "-0.01em" }],
        h3:      ["15px", { lineHeight: "1.4", fontWeight: "600" }],
        body:    ["14px", { lineHeight: "1.55", fontWeight: "400" }],
        small:   ["13px", { lineHeight: "1.45", fontWeight: "400" }],
        tiny:    ["11px", { lineHeight: "1.4", fontWeight: "600" }],
      },

      borderRadius: {
        sm:  "10px",
        md:  "14px",
        lg:  "18px",
        xl:  "22px",
        "2xl": "24px",
        "3xl": "28px",
      },

      boxShadow: {
        soft:   "0 2px 10px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.03)",
        card:   "0 10px 30px -10px rgba(37, 137, 255, 0.09), 0 1px 3px rgba(15, 23, 42, 0.04)",
        lift:   "0 16px 36px -12px rgba(37, 137, 255, 0.16), 0 4px 12px rgba(15, 23, 42, 0.05)",
        studio: "0 30px 70px -12px rgba(12, 74, 158, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.45) inset",
        pill:   "0 10px 25px -5px rgba(15, 23, 42, 0.09), 0 4px 10px -2px rgba(37, 137, 255, 0.06)",
        modal:  "0 24px 60px -12px rgba(12, 42, 84, 0.28)",
      },

      spacing: {
        18: "4.5rem",
        22: "5.5rem",
      },

      animation: {
        "fade-in": "fadeIn 0.2s ease-out",
        fadeIn: "fadeIn 0.28s ease-out",
        "slide-up": "slideUp 0.24s cubic-bezier(0.22, 1, 0.36, 1)",
        "pulse-soft": "pulseSoft 2s ease-in-out infinite",
      },
      keyframes: {
        fadeIn: {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
        slideUp: {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        pulseSoft: {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.6" },
        },
      },
    },
  },
  plugins: [],
};
