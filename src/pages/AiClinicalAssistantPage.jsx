// src/pages/AiClinicalAssistantPage.jsx
//
// Phase 3 — MedGemma Clinical Intelligence dedicated page (/clinical-ai).
// Assists authorized doctors, pharmacists, nurses, and lab specialists with
// structured clinical document understanding, lab explanation, prescription
// interpretation, medication safety flagging, and read-only OCR analysis.

import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, BrainCircuit, ScanLine } from "lucide-react";
import ClinicalChatInterface from "../components/clinical-ai/ClinicalChatInterface";

export default function AiClinicalAssistantPage({ userRole = "Admin", addToast }) {
  const location = useLocation();
  const navigate = useNavigate();
  const initialUploadId = location.state?.sourceUploadId || null;

  return (
    <div className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1440px] w-full mx-auto space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#2A7D75] text-white flex items-center justify-center shadow-sm shrink-0">
            <BrainCircuit size={22} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#0B192C] dark:text-white">
                AI Clinical Assistant
              </h1>
              <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-semibold bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border border-[#2A7D75]/25">
                MedGemma 1.5 4B Engine
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1">
              Clinical decision-support workspace for document summarization, lab interpretation,
              medication interaction flagging, and read-only Prescription OCR analysis.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate("/prescription-ocr")}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/70 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 transition-colors"
          >
            <ScanLine size={14} /> Prescription OCR
          </button>
          <button
            type="button"
            onClick={() => navigate("/clinical-assistant")}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/70 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 transition-colors"
          >
            <ArrowLeft size={14} /> Classic Safety Workbench
          </button>
        </div>
      </div>

      <ClinicalChatInterface
        userRole={userRole}
        initialUploadId={initialUploadId}
        addToast={addToast}
      />
    </div>
  );
}
