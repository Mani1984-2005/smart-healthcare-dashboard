// src/components/clinical-ai/ClinicalHistoryContext.jsx
import { useState } from "react";
import { Activity, Plus, ShieldCheck, X } from "lucide-react";

export default function ClinicalHistoryContext({
  context,
  onChange,
  disabled = false,
  isPatientScope = false,
}) {
  const [medDraft, setMedDraft] = useState("");
  const [allergyDraft, setAllergyDraft] = useState("");

  const addMedicine = () => {
    const clean = medDraft.trim();
    if (!clean) return;
    if ((context.currentMedicines || []).length >= 30) return;
    onChange({
      ...context,
      currentMedicines: [...(context.currentMedicines || []), clean],
    });
    setMedDraft("");
  };

  const removeMedicine = (idx) => {
    onChange({
      ...context,
      currentMedicines: (context.currentMedicines || []).filter((_, i) => i !== idx),
    });
  };

  const addAllergy = () => {
    const clean = allergyDraft.trim();
    if (!clean) return;
    if ((context.knownAllergies || []).length >= 20) return;
    onChange({
      ...context,
      knownAllergies: [...(context.knownAllergies || []), clean],
    });
    setAllergyDraft("");
  };

  const removeAllergy = (idx) => {
    onChange({
      ...context,
      knownAllergies: (context.knownAllergies || []).filter((_, i) => i !== idx),
    });
  };

  return (
    <div className="frost-panel rounded-2xl border border-slate-200/80 dark:border-slate-700/70 p-4 space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
            Clinical Context &amp; History
          </h3>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2A7D75] dark:text-[#7CD4CB]">
          <ShieldCheck size={12} /> Auto PHI-Redacted
        </span>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        Enter de-identified clinical details only. Any names, MRNs, emails, or phone numbers are
        automatically stripped before leaving the backend. Nothing is saved to browser storage.
      </p>

      {/* Current Medicines */}
      <div className="space-y-1.5">
        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
          Current Medicines
        </label>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={medDraft}
            disabled={disabled}
            onChange={(e) => setMedDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addMedicine();
              }
            }}
            placeholder="e.g., Warfarin 5mg, Aspirin 75mg"
            className="flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
          />
          <button
            type="button"
            disabled={disabled || !medDraft.trim()}
            onClick={addMedicine}
            aria-label="Add medicine"
            className="px-2.5 py-1.5 rounded-xl bg-[#2A7D75] hover:bg-[#236B64] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <Plus size={13} /> Add
          </button>
        </div>
        {(context.currentMedicines || []).length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {context.currentMedicines.map((med, idx) => (
              <span
                key={`${med}-${idx}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-medium bg-[#2A7D75]/10 text-[#1F635C] dark:text-[#7CD4CB] border border-[#2A7D75]/25"
              >
                {med}
                <button
                  type="button"
                  onClick={() => removeMedicine(idx)}
                  aria-label={`Remove ${med}`}
                  className="hover:text-rose-600 transition-colors"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Known Allergies */}
      <div className="space-y-1.5">
        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
          Known Allergies
        </label>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={allergyDraft}
            disabled={disabled}
            onChange={(e) => setAllergyDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addAllergy();
              }
            }}
            placeholder="e.g., Penicillin, Sulfa drugs"
            className="flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
          />
          <button
            type="button"
            disabled={disabled || !allergyDraft.trim()}
            onClick={addAllergy}
            aria-label="Add allergy"
            className="px-2.5 py-1.5 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 dark:hover:bg-slate-600 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <Plus size={13} /> Add
          </button>
        </div>
        {(context.knownAllergies || []).length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {context.knownAllergies.map((allergy, idx) => (
              <span
                key={`${allergy}-${idx}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-medium bg-[#E58A78]/15 text-[#9C3D2B] dark:text-[#F4B0A2] border border-[#E58A78]/40"
              >
                {allergy}
                <button
                  type="button"
                  onClick={() => removeAllergy(idx)}
                  aria-label={`Remove ${allergy}`}
                  className="hover:text-rose-700 transition-colors"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Working Diagnosis / Condition */}
      <div className="space-y-1">
        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
          Working Diagnosis / Clinical Condition
        </label>
        <input
          type="text"
          value={context.diagnosisText || ""}
          disabled={disabled}
          onChange={(e) => onChange({ ...context, diagnosisText: e.target.value })}
          maxLength={1000}
          placeholder="e.g., Atrial fibrillation, Type 2 diabetes, Stage 3 CKD"
          className="w-full px-3 py-1.5 rounded-xl text-xs bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40"
        />
      </div>

      {/* Authorized Patient Clinical History Summary */}
      {!isPatientScope && (
        <div className="space-y-1">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
            Authorized Clinical History Summary (Optional)
          </label>
          <textarea
            rows={3}
            value={context.patientHistorySummary || ""}
            disabled={disabled}
            onChange={(e) =>
              onChange({ ...context, patientHistorySummary: e.target.value })
            }
            maxLength={4000}
            placeholder="Paste de-identified clinical history points (prior admissions, comorbidities, baseline renal/hepatic function)..."
            className="w-full px-3 py-2 rounded-xl text-xs bg-white/90 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40 resize-y"
          />
        </div>
      )}
    </div>
  );
}
