// src/components/pharmacy/ocr/MedicineMatchResults.jsx
//
// Displays ranked Medicine Catalogue matching candidates with explicit
// attribute-level explanations (Name Match, Strength Match, Form Match, Overall Match),
// duplicate medication alerts, UNMATCHED badges, advisory-only therapeutic alternatives,
// and direct pharmacist actions to select or reject a candidate match.

import React, { useState } from 'react';
import ConfidenceIndicator from './ConfidenceIndicator.jsx';

function AttributePill({ label, status, detail }) {
  let cls = 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  if (status === 'High' || status === 'Exact') {
    cls = 'bg-[#2A7D75]/10 text-[#1F625B] border-[#2A7D75]/30 dark:bg-[#2A7D75]/20 dark:text-teal-200';
  } else if (status === 'Different' || status === 'Unmatched' || status === 'None') {
    cls = 'bg-[#E58A78]/20 text-[#9E3C2B] border-[#E58A78]/50 dark:bg-red-900/30 dark:text-red-200';
  } else if (status === 'Partial' || status === 'Missing' || status === 'Requires review' || status === 'Unverified') {
    cls = 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-200';
  }
  return (
    <div
      className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${cls}`}
      title={detail || ''}
    >
      <span className="block text-[10px] font-semibold uppercase opacity-75">{label}</span>
      <span className="block font-bold mt-0.5">{status}</span>
      {detail && <span className="block text-[10px] opacity-85 mt-0.5 leading-snug">{detail}</span>}
    </div>
  );
}

export default function MedicineMatchResults({
  medicineMatching,
  selectedMatches = {}, // { [medicineIndex]: { catalogueId, genericName, rejected } }
  onSelectCandidate,
  onRejectMatch,
}) {
  const [expandedAlternatives, setExpandedAlternatives] = useState({});

  if (!medicineMatching) return null;

  const items = medicineMatching.items || [];
  const duplicates = medicineMatching.duplicates || [];

  const toggleAlternatives = (idx) => {
    setExpandedAlternatives((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <section
      aria-label="Medicine catalogue matching results"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#0B192C] dark:text-white">
            Medicine Intelligence &amp; Catalogue Matching
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Ranked formulary candidates with attribute-level verification. Different strengths or dosage forms are never treated as exact matches.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold tabular-nums">
          <span className="px-2 py-0.5 rounded-md bg-[#2A7D75]/10 text-[#1F625B] border border-[#2A7D75]/30">
            {medicineMatching.exactMatchCount ?? 0} Exact
          </span>
          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
            {medicineMatching.reviewRequiredCount ?? 0} Review
          </span>
          <span className="px-2 py-0.5 rounded-md bg-[#E58A78]/20 text-[#9E3C2B] border border-[#E58A78]/50">
            {medicineMatching.unmatchedCount ?? 0} Unmatched
          </span>
        </div>
      </div>

      {/* Duplicate Medication Alerts */}
      {duplicates.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-[#E58A78]/60 bg-[#E58A78]/10 dark:bg-red-950/30 p-3"
        >
          <p className="text-xs font-bold text-[#9E3C2B] dark:text-red-200">
            Duplicate Medication Alert ({duplicates.length})
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-[#9E3C2B] dark:text-red-300 list-disc list-inside">
            {duplicates.map((d, i) => (
              <li key={i}>{d.message}</li>
            ))}
          </ul>
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-4 text-center text-xs text-slate-500">
          No extracted medicines available for catalogue matching.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const selection = selectedMatches[item.index] || null;
            const isRejected = Boolean(selection?.rejected);
            const top = item.topCandidate;
            const candidates = item.candidates || [];
            const alternatives = item.advisoryAlternatives || [];
            const showAlts = Boolean(expandedAlternatives[item.index]);

            return (
              <div
                key={item.index}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 p-3.5 space-y-3"
              >
                {/* Item header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#0B192C] dark:text-white">
                        #{item.index + 1} · {item.extractedName || 'Unknown medicine'}
                      </span>
                      {item.extractedStrength && (
                        <span className="text-xs font-mono font-semibold px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                          {item.extractedStrength}
                        </span>
                      )}
                      {item.extractedForm && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 capitalize">
                          {item.extractedForm}
                        </span>
                      )}
                      {item.matchStatus === 'UNMATCHED' && (
                        <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded bg-[#E58A78]/20 text-[#9E3C2B] border border-[#E58A78]/50">
                          UNMATCHED
                        </span>
                      )}
                      {item.isDuplicate && (
                        <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-200">
                          Duplicate
                        </span>
                      )}
                      {isRejected && (
                        <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded bg-slate-200 text-slate-700">
                          Match Rejected by Pharmacist
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                      {item.explanation}
                    </p>
                  </div>

                  <ConfidenceIndicator
                    label="Match"
                    percentage={item.matchStatus === 'UNMATCHED' ? 0 : item.matchConfidence}
                    type="match"
                    compact
                  />
                </div>

                {/* Top candidate attribute-level explanation grid */}
                {top && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                    <AttributePill
                      label="Name Match"
                      status={top.attributeExplanation.nameMatch}
                      detail={top.attributeExplanation.nameDetail}
                    />
                    <AttributePill
                      label="Strength Match"
                      status={top.attributeExplanation.strengthMatch}
                      detail={top.attributeExplanation.strengthDetail}
                    />
                    <AttributePill
                      label="Form Match"
                      status={top.attributeExplanation.formMatch}
                      detail={top.attributeExplanation.formDetail}
                    />
                    <AttributePill
                      label="Overall Match"
                      status={top.attributeExplanation.overallMatch}
                      detail={top.attributeExplanation.overallReason}
                    />
                  </div>
                )}

                {/* Ranked candidate list */}
                {candidates.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Ranked Catalogue Candidates ({candidates.length})
                      </span>
                      {typeof onRejectMatch === 'function' && (
                        <button
                          type="button"
                          onClick={() => onRejectMatch(item.index)}
                          className="text-[11px] font-semibold text-[#9E3C2B] hover:underline"
                        >
                          {isRejected ? 'Rejected (click to keep rejected)' : 'Reject Automated Match'}
                        </button>
                      )}
                    </div>

                    {candidates.map((cand) => {
                      const isChosen =
                        !isRejected && selection?.catalogueId === cand.catalogueId;
                      return (
                        <div
                          key={cand.catalogueId}
                          className={`rounded-lg border p-2.5 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                            isChosen
                              ? 'border-[#2A7D75] bg-[#2A7D75]/5 dark:bg-[#2A7D75]/15'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-[#0B192C] dark:text-white">
                                {cand.genericName}
                              </span>
                              <span className="text-[11px] text-slate-500">
                                ({cand.category})
                              </span>
                              {cand.highRisk && (
                                <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                                  High-Risk
                                </span>
                              )}
                              {cand.controlledSubstance && (
                                <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">
                                  Controlled
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Brands: {cand.brandNames?.join(', ') || '—'} · Strengths:{' '}
                              {cand.commonDosages?.join(', ') || '—'} · Forms:{' '}
                              {cand.dosageForms?.join(', ') || '—'}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <ConfidenceIndicator percentage={cand.matchPercentage} type="match" compact />
                            {typeof onSelectCandidate === 'function' && (
                              <button
                                type="button"
                                onClick={() => onSelectCandidate(item.index, cand)}
                                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                                  isChosen
                                    ? 'bg-[#2A7D75] text-white'
                                    : 'border border-slate-300 dark:border-slate-600 text-[#0B192C] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {isChosen ? 'Selected' : 'Select Match'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Advisory-only therapeutic alternatives (never auto-substituted) */}
                {alternatives.length > 0 && (
                  <div className="pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
                    <button
                      type="button"
                      onClick={() => toggleAlternatives(item.index)}
                      className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#2A7D75]"
                    >
                      {showAlts
                        ? 'Hide advisory therapeutic-class alternatives'
                        : `View ${alternatives.length} advisory therapeutic-class alternative(s) (never auto-substituted)`}
                    </button>
                    {showAlts && (
                      <div className="mt-2 space-y-1.5">
                        <p className="text-[11px] text-amber-800 dark:text-amber-300 font-medium">
                          Advisory only: Therapeutic alternatives require explicit prescriber or formulary authorization before any substitution.
                        </p>
                        {alternatives.map((alt) => (
                          <div
                            key={alt.catalogueId}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                          >
                            <span className="font-semibold text-[#0B192C] dark:text-white">
                              {alt.genericName}
                            </span>{' '}
                            <span className="text-slate-500">
                              ({alt.brandNames?.join(', ') || 'Generic'}) — {alt.commonDosages?.join(', ') || '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        {medicineMatching.advisoryNote}
      </p>
    </section>
  );
}
