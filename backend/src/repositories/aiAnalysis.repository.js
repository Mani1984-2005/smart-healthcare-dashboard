import pool from '../config/db.js';

export async function findPrescriptionForAnalysis(id, client = pool) {
  const { rows } = await client.query(`SELECT * FROM prescriptions WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function upsertAnalysis(analysis, { prescriptionId, knownAllergies }, client = pool) {
  const { rows } = await client.query(
    `INSERT INTO ai_analyses (
       prescription_id, patient_name, patient_name_confidence, doctor_name, doctor_name_confidence,
       diagnosis, diagnosis_confidence, summary, overall_confidence, risk_level,
       medicines_count, interactions_count, duplicates_count, allergy_warnings_count,
       contraindications_count, high_risk_count, analysis_version, known_allergies_input
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     ON CONFLICT (prescription_id) DO UPDATE SET
       patient_name = EXCLUDED.patient_name,
       patient_name_confidence = EXCLUDED.patient_name_confidence,
       doctor_name = EXCLUDED.doctor_name,
       doctor_name_confidence = EXCLUDED.doctor_name_confidence,
       diagnosis = EXCLUDED.diagnosis,
       diagnosis_confidence = EXCLUDED.diagnosis_confidence,
       summary = EXCLUDED.summary,
       overall_confidence = EXCLUDED.overall_confidence,
       risk_level = EXCLUDED.risk_level,
       medicines_count = EXCLUDED.medicines_count,
       interactions_count = EXCLUDED.interactions_count,
       duplicates_count = EXCLUDED.duplicates_count,
       allergy_warnings_count = EXCLUDED.allergy_warnings_count,
       contraindications_count = EXCLUDED.contraindications_count,
       high_risk_count = EXCLUDED.high_risk_count,
       analysis_version = EXCLUDED.analysis_version,
       known_allergies_input = EXCLUDED.known_allergies_input,
       updated_at = now()
     RETURNING *`,
    [
      prescriptionId,
      analysis.patientName,
      analysis.patientNameConfidence,
      analysis.doctorName,
      analysis.doctorNameConfidence,
      analysis.diagnosis,
      analysis.diagnosisConfidence,
      analysis.summary,
      analysis.overallConfidence,
      analysis.riskLevel,
      analysis.medicines.length,
      analysis.interactions.length,
      analysis.duplicates.length,
      analysis.allergyWarnings.length,
      analysis.contraindications.length,
      analysis.highRiskMedicines.length,
      analysis.version,
      knownAllergies,
    ]
  );
  return rows[0];
}

export async function clearAnalysisChildren(analysisId, client = pool) {
  await client.query(`DELETE FROM extracted_medicines WHERE analysis_id = $1`, [analysisId]);
  await client.query(`DELETE FROM drug_interactions_detected WHERE analysis_id = $1`, [analysisId]);
  await client.query(`DELETE FROM duplicate_medicine_flags WHERE analysis_id = $1`, [analysisId]);
  await client.query(`DELETE FROM allergy_warnings WHERE analysis_id = $1`, [analysisId]);
  await client.query(`DELETE FROM contraindication_flags WHERE analysis_id = $1`, [analysisId]);
}

export async function insertExtractedMedicine(analysisId, med, client = pool) {
  await client.query(
    `INSERT INTO extracted_medicines (
       analysis_id, raw_text, medicine_key, generic_name, matched_as, match_kind, category,
       dosage, dosage_amount, dosage_unit, frequency, frequency_code, duration, duration_days,
       route, is_high_risk, is_controlled, allergy_class, confidence
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      analysisId, med.rawText, med.medicineId, med.genericName, med.matchedAs, med.matchKind, med.category,
      med.dosage, med.dosageAmount, med.dosageUnit, med.frequency, med.frequencyCode, med.duration, med.durationDays,
      med.route, med.isHighRisk, med.isControlled, med.allergyClass, med.confidence,
    ]
  );
}

export async function insertInteraction(analysisId, inter, client = pool) {
  await client.query(
    `INSERT INTO drug_interactions_detected (analysis_id, medicine_a, medicine_b, severity, description)
     VALUES ($1,$2,$3,$4,$5)`,
    [analysisId, inter.medicineA, inter.medicineB, inter.severity, inter.description]
  );
}

export async function insertDuplicateFlag(analysisId, dup, client = pool) {
  await client.query(
    `INSERT INTO duplicate_medicine_flags (analysis_id, medicine_name, occurrence_count)
     VALUES ($1,$2,$3)`,
    [analysisId, dup.medicineName, dup.occurrenceCount]
  );
}

export async function insertAllergyWarning(analysisId, warn, client = pool) {
  await client.query(
    `INSERT INTO allergy_warnings (analysis_id, medicine_name, allergy_class, matched_allergy, severity, description)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [analysisId, warn.medicineName, warn.allergyClass, warn.matchedAllergy, warn.severity, warn.description]
  );
}

export async function insertContraindicationFlag(analysisId, flag, client = pool) {
  await client.query(
    `INSERT INTO contraindication_flags (analysis_id, medicine_name, condition, severity, description)
     VALUES ($1,$2,$3,$4,$5)`,
    [analysisId, flag.medicineName, flag.condition, flag.severity, flag.description]
  );
}

export async function findAnalysisIdByPrescription(prescriptionId, client = pool) {
  const { rows } = await client.query(
    `SELECT id FROM ai_analyses WHERE prescription_id = $1`,
    [prescriptionId]
  );
  return rows[0]?.id || null;
}

export async function findFullAnalysisById(analysisId, client = pool) {
  const [analysisRes, medsRes, interRes, dupRes, allergyRes, contraRes] = await Promise.all([
    client.query(`SELECT * FROM ai_analyses WHERE id = $1`, [analysisId]),
    client.query(`SELECT * FROM extracted_medicines WHERE analysis_id = $1 ORDER BY confidence DESC`, [analysisId]),
    client.query(`SELECT * FROM drug_interactions_detected WHERE analysis_id = $1`, [analysisId]),
    client.query(`SELECT * FROM duplicate_medicine_flags WHERE analysis_id = $1`, [analysisId]),
    client.query(`SELECT * FROM allergy_warnings WHERE analysis_id = $1`, [analysisId]),
    client.query(`SELECT * FROM contraindication_flags WHERE analysis_id = $1`, [analysisId]),
  ]);
  return {
    analysis: analysisRes.rows[0],
    medicines: medsRes.rows,
    interactions: interRes.rows,
    duplicates: dupRes.rows,
    allergyWarnings: allergyRes.rows,
    contraindications: contraRes.rows,
  };
}
