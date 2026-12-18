import pool from '../config/db.js';

function buildScopeClause({ hospitalId, platformAdmin, strictMode, patientId }) {
  const conditions = [];
  const params = [];
  if (!platformAdmin && hospitalId) {
    params.push(hospitalId);
    conditions.push(
      strictMode
        ? `p.hospital_id = $${params.length}`
        : `(p.hospital_id = $${params.length} OR p.hospital_id IS NULL)`
    );
  }
  if (patientId) {
    params.push(patientId);
    conditions.push(`p.patient_id::text = $${params.length}`);
  }
  return {
    whereSql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export async function getDashboardAggregates(scope, client = pool) {
  const { whereSql, params } = buildScopeClause(scope);

  const [
    totals,
    topMedicines,
    topInteractions,
    trend,
    recentHighRisk,
  ] = await Promise.all([
    client.query(
      `SELECT
        (SELECT COUNT(*)::int
           FROM prescriptions p
           ${whereSql}) AS total_prescriptions,
        COUNT(*)::int AS total_analyses,
        COALESCE(ROUND(AVG(a.overall_confidence)::numeric, 2), 0) AS avg_confidence,
        COUNT(*) FILTER (WHERE a.risk_level = 'low')::int AS risk_low,
        COUNT(*) FILTER (WHERE a.risk_level = 'medium')::int AS risk_medium,
        COUNT(*) FILTER (WHERE a.risk_level = 'high')::int AS risk_high,
        COUNT(*) FILTER (WHERE a.risk_level = 'critical')::int AS risk_critical,
        (SELECT COUNT(*)::int
           FROM allergy_warnings aw
           JOIN ai_analyses a ON a.id = aw.analysis_id
           JOIN prescriptions p ON p.id = a.prescription_id
           ${whereSql}) AS total_allergy_warnings,
        (SELECT COUNT(*)::int
           FROM drug_interactions_detected di
           JOIN ai_analyses a ON a.id = di.analysis_id
           JOIN prescriptions p ON p.id = a.prescription_id
           ${whereSql}) AS total_interactions,
        (SELECT COUNT(*)::int
           FROM duplicate_medicine_flags dm
           JOIN ai_analyses a ON a.id = dm.analysis_id
           JOIN prescriptions p ON p.id = a.prescription_id
           ${whereSql}) AS total_duplicates,
        (SELECT COUNT(*)::int
           FROM extracted_medicines em
           JOIN ai_analyses a ON a.id = em.analysis_id
           JOIN prescriptions p ON p.id = a.prescription_id
           ${whereSql} ${whereSql ? 'AND' : 'WHERE'} em.is_high_risk = true) AS total_high_risk_medicines
      FROM ai_analyses a
      JOIN prescriptions p ON p.id = a.prescription_id
      ${whereSql}`,
      params
    ),
    client.query(
      `SELECT em.generic_name, COUNT(*)::int AS count
       FROM extracted_medicines em
       JOIN ai_analyses a ON a.id = em.analysis_id
       JOIN prescriptions p ON p.id = a.prescription_id
       ${whereSql}
       GROUP BY em.generic_name
       ORDER BY count DESC
       LIMIT 10`,
      params
    ),
    client.query(
      `SELECT di.medicine_a, di.medicine_b, di.severity, COUNT(*)::int AS count
       FROM drug_interactions_detected di
       JOIN ai_analyses a ON a.id = di.analysis_id
       JOIN prescriptions p ON p.id = a.prescription_id
       ${whereSql}
       GROUP BY di.medicine_a, di.medicine_b, di.severity
       ORDER BY count DESC
       LIMIT 10`,
      params
    ),
    client.query(
      `SELECT DATE(a.created_at) AS day, COUNT(*)::int AS count
       FROM ai_analyses a
       JOIN prescriptions p ON p.id = a.prescription_id
       ${whereSql} ${whereSql ? 'AND' : 'WHERE'} a.created_at >= now() - interval '30 days'
       GROUP BY DATE(a.created_at)
       ORDER BY day ASC`,
      params
    ),
    client.query(
      `SELECT a.id, a.prescription_id, a.patient_name, a.risk_level, a.created_at, p.original_filename
       FROM ai_analyses a
       JOIN prescriptions p ON p.id = a.prescription_id
       ${whereSql} ${whereSql ? 'AND' : 'WHERE'} a.risk_level IN ('high', 'critical')
       ORDER BY a.created_at DESC
       LIMIT 10`,
      params
    ),
  ]);

  return {
    totals: totals.rows[0],
    topMedicines: topMedicines.rows,
    topInteractions: topInteractions.rows,
    trend: trend.rows,
    recentHighRisk: recentHighRisk.rows,
  };
}
