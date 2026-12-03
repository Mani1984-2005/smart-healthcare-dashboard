// backend/src/services/medgemmaEvidence.service.js
//
// Modular Evidence Grounding & Clinical Reference Layer for MedGemma Phase 3.
//
// Strict Anti-Hallucination & Attribution Rules:
//  - Prioritizes authoritative, verifiable public clinical reference organizations:
//    WHO, CDSCO (India), ICMR, NIH DailyMed / MedlinePlus, and NICE / BNF.
//  - NEVER fabricates citations, DOIs, or study URLs.
//  - Explicitly states "Not externally verified" when live external literature
//    retrieval is unavailable or when no curated reference matches.
//  - Reuses the existing deterministic medicineDatabase + drugSafety service for
//    structured drug-interaction, allergy, duplicate, and contraindication flags,
//    kept strictly separated from AI-generated interpretation.

import { MEDICINE_NAME_INDEX, getMedicineById } from '../data/medicineDatabase.js';
import {
  detectInteractions,
  detectDuplicates,
  detectAllergyWarnings,
  detectContraindications,
  detectHighRiskMedicines,
  computeRiskLevel,
} from './drugSafety.service.js';

export const TRUSTED_EVIDENCE_DOMAINS = Object.freeze([
  'who.int',
  'cdsco.gov.in',
  'icmr.gov.in',
  'dailymed.nlm.nih.gov',
  'medlineplus.gov',
  'nice.org.uk',
  'fda.gov',
  'cdc.gov',
  'ncbi.nlm.nih.gov',
]);

/**
 * Curated, verifiable institutional clinical reference directory.
 * Every entry points to an official public portal with accurate organization
 * and update year. No invented paper citations or fabricated URLs.
 */
export const CURATED_CLINICAL_REFERENCES = Object.freeze([
  {
    id: 'who-eml-2023',
    title: 'WHO Model List of Essential Medicines (23rd List)',
    organization: 'World Health Organization (WHO)',
    url: 'https://www.who.int/groups/expert-committee-on-selection-and-use-of-essential-medicines/essential-medicines-lists',
    publishedOrUpdated: '2023',
    category: 'essential_medicines',
    topics: ['medicine', 'prescription', 'dosage', 'antibiotic', 'amoxicillin', 'paracetamol', 'metformin', 'essential'],
  },
  {
    id: 'who-medication-safety',
    title: 'WHO Medication Without Harm — Global Patient Safety Challenge',
    organization: 'World Health Organization (WHO)',
    url: 'https://www.who.int/initiatives/medication-without-harm',
    publishedOrUpdated: '2023',
    category: 'medication_safety',
    topics: ['interaction', 'allergy', 'warfarin', 'aspirin', 'high-risk', 'polypharmacy', 'prescription', 'safety', 'dispensing'],
  },
  {
    id: 'cdsco-drug-safety',
    title: 'CDSCO Central Drugs Standard Control Organization — Approved Drugs & Safety Alerts',
    organization: 'CDSCO (Ministry of Health & Family Welfare, India)',
    url: 'https://cdsco.gov.in/opencms/opencms/en/Home/',
    publishedOrUpdated: '2024',
    category: 'regulatory_india',
    topics: ['cdsco', 'india', 'drug', 'prescription', 'interaction', 'contraindication', 'pharmacovigilance', 'medicine'],
  },
  {
    id: 'icmr-standard-treatment-workflows',
    title: 'ICMR Standard Treatment Workflows (STWs) for Clinical Practice',
    organization: 'Indian Council of Medical Research (ICMR)',
    url: 'https://www.icmr.gov.in/standard-treatment-workflows',
    publishedOrUpdated: '2024',
    category: 'clinical_guidelines_india',
    topics: ['icmr', 'hypertension', 'diabetes', 'metformin', 'infection', 'asthma', 'cardiac', 'chest pain', 'clinical', 'treatment', 'history'],
  },
  {
    id: 'icmr-antimicrobial-stewardship',
    title: 'ICMR Treatment Guidelines for Antimicrobial Use in Common Syndromes',
    organization: 'Indian Council of Medical Research (ICMR)',
    url: 'https://www.icmr.gov.in/',
    publishedOrUpdated: '2022',
    category: 'antimicrobial_stewardship',
    topics: ['antibiotic', 'amoxicillin', 'azithromycin', 'ciprofloxacin', 'doxycycline', 'infection', 'fever', 'penicillin'],
  },
  {
    id: 'nih-dailymed-labeling',
    title: 'DailyMed Official Drug Labeling & Prescribing Information',
    organization: 'U.S. National Library of Medicine (NIH)',
    url: 'https://dailymed.nlm.nih.gov/dailymed/',
    publishedOrUpdated: '2024',
    category: 'drug_labeling',
    topics: ['warfarin', 'aspirin', 'metformin', 'atorvastatin', 'lisinopril', 'losartan', 'ibuprofen', 'omeprazole', 'dosing', 'interaction', 'contraindication'],
  },
  {
    id: 'nih-medlineplus-lab-tests',
    title: 'MedlinePlus Laboratory Tests Reference Directory',
    organization: 'U.S. National Library of Medicine (NIH)',
    url: 'https://medlineplus.gov/lab-tests/',
    publishedOrUpdated: '2024',
    category: 'laboratory_reference',
    topics: ['lab', 'laboratory', 'hba1c', 'hemoglobin', 'creatinine', 'egfr', 'inr', 'platelet', 'wbc', 'cbc', 'bilirubin', 'alt', 'ast', 'potassium', 'sodium', 'glucose', 'tsh', 'cholesterol', 'ldl'],
  },
  {
    id: 'nice-clinical-guidance',
    title: 'NICE Evidence-Based Clinical Guidelines',
    organization: 'National Institute for Health and Care Excellence (NICE)',
    url: 'https://www.nice.org.uk/guidance',
    publishedOrUpdated: '2024',
    category: 'clinical_guidelines',
    topics: ['triage', 'cardiovascular', 'diabetes', 'anticoagulation', 'warfarin', 'renal', 'hepatic', 'summary', 'history'],
  },
]);

export function isTrustedReferenceUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return TRUSTED_EVIDENCE_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Filters and validates any citations returned by an AI model.
 * Fabricated, non-HTTPS, or non-trusted URLs are rejected and counted rather
 * than presented to clinicians as verified references.
 */
export function validateModelCitations(rawCitations = []) {
  if (!Array.isArray(rawCitations) || rawCitations.length === 0) {
    return { verifiedCitations: [], rejectedCitations: [] };
  }

  const curatedByUrl = new Map(CURATED_CLINICAL_REFERENCES.map((r) => [r.url.toLowerCase(), r]));
  const verifiedCitations = [];
  const rejectedCitations = [];

  for (const item of rawCitations) {
    if (!item || typeof item !== 'object') {
      rejectedCitations.push({ reason: 'Invalid citation format' });
      continue;
    }
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const organization = typeof item.organization === 'string' ? item.organization.trim() : '';

    if (!url || !isTrustedReferenceUrl(url)) {
      rejectedCitations.push({
        title: title || 'Unnamed citation',
        url: url || null,
        reason: 'Citation URL is missing, non-HTTPS, or outside trusted clinical reference domains.',
      });
      continue;
    }

    const matchedCurated = curatedByUrl.get(url.toLowerCase());
    if (!matchedCurated) {
      // Do not pass unverified deep links invented by an LLM as verified citations
      rejectedCitations.push({
        title: title || 'Unverified reference',
        url,
        reason: 'Citation could not be independently verified against the curated reference index.',
      });
      continue;
    }

    verifiedCitations.push({
      id: matchedCurated.id,
      title: matchedCurated.title,
      organization: matchedCurated.organization || organization,
      url: matchedCurated.url,
      publishedOrUpdated: matchedCurated.publishedOrUpdated,
      sourceType: 'curated_reference_index',
      verified: true,
    });
  }

  return { verifiedCitations, rejectedCitations };
}

/**
 * Resolves free-text medicine entries against the existing deterministic
 * hospital medicine database and runs interaction, duplicate, allergy,
 * contraindication, and high-risk checks.
 */
function resolveMedicineFromText(rawLabel) {
  const lower = String(rawLabel || '').toLowerCase().trim();
  if (!lower) return null;
  // Prefer exact/longest match from MEDICINE_NAME_INDEX
  let best = null;
  for (const entry of MEDICINE_NAME_INDEX) {
    if (lower === entry.name || lower.includes(entry.name)) {
      if (!best || entry.name.length > best.name.length) {
        best = entry;
      }
    }
  }
  return best ? getMedicineById(best.id) : null;
}

export function evaluateDeterministicDrugSafety({
  currentMedicines = [],
  knownAllergies = [],
  diagnosisText = '',
} = {}) {
  const recognized = [];
  const unrecognizedMedicines = [];

  for (const rawMed of Array.isArray(currentMedicines) ? currentMedicines : []) {
    const label = String(rawMed || '').trim();
    if (!label) continue;
    const hit = resolveMedicineFromText(label);
    if (hit) {
      recognized.push({
        medicineId: hit.id,
        genericName: hit.genericName,
        brandNames: hit.brandNames || [],
        category: hit.category,
        allergyClass: hit.allergyClass || null,
        isHighRisk: Boolean(hit.highRisk),
        isControlled: Boolean(hit.controlledSubstance),
        rawText: label,
      });
    } else {
      unrecognizedMedicines.push(label);
    }
  }

  const interactions = detectInteractions(recognized);
  const duplicates = detectDuplicates(recognized);
  const allergyWarnings = detectAllergyWarnings(recognized, knownAllergies);
  const contraindications = detectContraindications(recognized, diagnosisText);
  const highRiskMedicines = detectHighRiskMedicines(recognized);
  const riskLevel = computeRiskLevel({
    interactions,
    allergyWarnings,
    contraindications,
    highRiskMedicines,
  });

  return {
    source: 'deterministic_hospital_drug_safety_kb',
    isAiGenerated: false,
    recognizedMedicineCount: recognized.length,
    recognizedMedicines: recognized.map((m) => ({
      medicineId: m.medicineId,
      genericName: m.genericName,
      category: m.category,
      isHighRisk: m.isHighRisk,
      isControlled: m.isControlled,
    })),
    unrecognizedMedicines,
    riskLevel,
    interactions,
    duplicates,
    allergyWarnings,
    contraindications,
    highRiskMedicines,
    hasFindings:
      interactions.length > 0 ||
      duplicates.length > 0 ||
      allergyWarnings.length > 0 ||
      contraindications.length > 0 ||
      highRiskMedicines.length > 0,
  };
}

/**
 * Retrieves matching institutional references from the curated authoritative
 * directory and runs local deterministic medication safety verification.
 * Explicitly signals when live external retrieval is unavailable.
 */
export function retrieveClinicalEvidence({
  query = '',
  documentText = '',
  medicines = [],
  allergies = [],
  diagnosisText = '',
  taskType = 'clinical_qa',
} = {}) {
  const corpus = [
    String(query || ''),
    String(documentText || ''),
    ...(Array.isArray(medicines) ? medicines : []),
    ...(Array.isArray(allergies) ? allergies : []),
    String(diagnosisText || ''),
    String(taskType || ''),
  ]
    .join(' ')
    .toLowerCase();

  const scored = [];
  for (const ref of CURATED_CLINICAL_REFERENCES) {
    let score = 0;
    for (const topic of ref.topics) {
      if (corpus.includes(topic)) {
        score += 1;
      }
    }
    if (taskType === 'lab_explanation' && ref.category === 'laboratory_reference') {
      score += 3;
    }
    if (
      (taskType === 'medication_safety' || taskType === 'prescription_interpretation' || taskType === 'ocr_analysis') &&
      (ref.category === 'medication_safety' || ref.category === 'drug_labeling' || ref.category === 'regulatory_india')
    ) {
      score += 2;
    }
    if (score > 0) {
      scored.push({ ref, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const references = scored.slice(0, 5).map(({ ref }) => ({
    id: ref.id,
    title: ref.title,
    organization: ref.organization,
    url: ref.url,
    publishedOrUpdated: ref.publishedOrUpdated,
    category: ref.category,
    sourceType: 'curated_reference_index',
    verified: true,
  }));

  const drugSafetyFindings = evaluateDeterministicDrugSafety({
    currentMedicines: medicines,
    knownAllergies: allergies,
    diagnosisText,
  });

  const liveExternalRetrievalEnabled = false;
  const externallyVerified = false;
  const verificationStatus =
    references.length > 0 ? 'curated_reference_index_only' : 'not_externally_verified';

  const verificationNotice =
    references.length > 0
      ? 'Not externally verified via live literature search — references below are curated institutional portals (WHO, CDSCO, ICMR, NIH, NICE). Clinicians must verify specific recommendations against current official guidelines.'
      : 'Not externally verified — no matching institutional reference was retrieved and live external medical literature retrieval is not enabled. Confirm all clinical decisions against current official guidelines.';

  return {
    liveExternalRetrievalEnabled,
    externallyVerified,
    verificationStatus,
    verificationNotice,
    references,
    drugSafetyFindings,
  };
}
