// src/components/clinical-ai/ClinicalInputPanel.jsx
import { Send, Square, Stethoscope } from "lucide-react";
import { MEDGEMMA_TASK_MODES, canRoleAccessTask } from "../../api/medgemma";

const QUICK_PROMPTS = [
  {
    label: "Warfarin + Aspirin Check",
    taskType: "medication_safety",
    question:
      "Review concurrent Warfarin 5mg and Aspirin 75mg therapy for bleeding risks, monitoring priorities, and clinician verification steps.",
    medicines: ["Warfarin 5mg", "Aspirin 75mg"],
    allergies: [],
    diagnosisText: "Atrial fibrillation",
  },
  {
    label: "Lab Report Interpretation",
    taskType: "lab_explanation",
    question:
      "Explain these metabolic and renal lab values, identify missing clinical context, and suggest verification priorities for the attending physician.",
    documentText:
      "HbA1c: 8.6% (Ref <5.7%)\nFasting Glucose: 184 mg/dL\nSerum Creatinine: 1.7 mg/dL\neGFR: 41 mL/min/1.73m2\nPotassium: 4.8 mEq/L",
    medicines: ["Metformin 1000mg"],
    diagnosisText: "Type 2 diabetes with renal impairment",
  },
  {
    label: "Penicillin Allergy Screen",
    taskType: "prescription_interpretation",
    question:
      "Review Amoxicillin 500mg prescription against documented Penicillin allergy and flag pharmacist verification actions.",
    medicines: ["Amoxicillin 500mg"],
    allergies: ["Penicillin"],
    diagnosisText: "Upper respiratory infection",
  },
];

export default function ClinicalInputPanel({
  taskType,
  onTaskTypeChange,
  question,
  onQuestionChange,
  allowedTasks = [],
  onSubmit,
  onCancel,
  onApplyPreset,
  isBusy = false,
  isPatientScope = false,
}) {
  const activeTask =
    MEDGEMMA_TASK_MODES.find((t) => t.id === taskType) || MEDGEMMA_TASK_MODES[0];

  const handleFormSubmit = (e) => {
    e.preventDefault();
    if (isBusy) return;
    onSubmit();
  };

  return (
    <form
      onSubmit={handleFormSubmit}
      className="frost-panel rounded-2xl border border-slate-200/80 dark:border-slate-700/70 p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Stethoscope size={16} className="text-[#2A7D75] dark:text-[#7CD4CB]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] dark:text-white">
            Clinical Query &amp; Task Mode
          </h3>
        </div>
        {isPatientScope && (
          <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
            Patient Educational Scope
          </span>
        )}
      </div>

      {/* Task Mode Selector */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-1.5">
        {MEDGEMMA_TASK_MODES.map((mode) => {
          const permitted = canRoleAccessTask(allowedTasks, mode.id);
          const selected = taskType === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              disabled={!permitted || isBusy}
              onClick={() => onTaskTypeChange(mode.id)}
              title={
                permitted
                  ? mode.description
                  : "Not permitted for your current clinical role"
              }
              className={`px-2.5 py-2 rounded-xl text-xs font-semibold text-left border transition-colors ${
                selected
                  ? "bg-[#2A7D75] text-white border-[#2A7D75]"
                  : permitted
                  ? "bg-white/80 dark:bg-slate-900/60 text-slate-700 dark:text-slate-200 border-slate-200/80 dark:border-slate-700/70 hover:border-[#2A7D75]/50"
                  : "bg-slate-100/60 dark:bg-slate-900/30 text-slate-400 dark:text-slate-600 border-slate-200/50 dark:border-slate-800 cursor-not-allowed"
              }`}
            >
              <span className="block truncate">{mode.shortLabel}</span>
            </button>
          );
        })}
      </div>

      <p className="text-xs text-slate-500 dark:text-slate-400">{activeTask.description}</p>

      {/* Synthetic Quick Clinical Examples (Clinician roles only) */}
      {!isPatientScope && onApplyPreset && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
            Synthetic test cases:
          </span>
          {QUICK_PROMPTS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={isBusy || !canRoleAccessTask(allowedTasks, preset.taskType)}
              onClick={() => onApplyPreset(preset)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:border-[#2A7D75]/50 transition-colors disabled:opacity-40"
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}

      {/* Question Input */}
      <div className="space-y-1.5">
        <label
          htmlFor="medgemma-clinical-question"
          className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
        >
          Clinical Question or Instruction
        </label>
        <textarea
          id="medgemma-clinical-question"
          rows={3}
          value={question}
          disabled={isBusy}
          onChange={(e) => onQuestionChange(e.target.value)}
          maxLength={4000}
          placeholder={activeTask.placeholder}
          className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-white/95 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#2A7D75]/40 resize-y"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {question.length} / 4,000 characters
          </span>

          <div className="flex items-center gap-2">
            {isBusy && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-[#E58A78] text-[#9C3D2B] dark:text-[#F4B0A2] hover:bg-[#E58A78]/15 inline-flex items-center gap-1.5 transition-colors"
              >
                <Square size={12} /> Cancel Request
              </button>
            )}
            <button
              type="submit"
              disabled={isBusy}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#2A7D75] hover:bg-[#236B64] disabled:opacity-50 text-white inline-flex items-center gap-1.5 transition-colors shadow-sm"
            >
              <Send size={13} />
              {isBusy ? "Running Clinical Analysis..." : "Run MedGemma Analysis"}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
