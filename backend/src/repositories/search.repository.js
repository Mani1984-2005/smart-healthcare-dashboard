import pool from '../config/db.js';

const SELECT_COLUMNS = `
  a.id, a.prescription_id, a.patient_name, a.doctor_name, a.diagnosis,
  a.risk_level, a.overall_confidence, a.medicines_count, a.interactions_count,
  a.allergy_warnings_count, a.high_risk_count, a.created_at,
  p.original_filename,
  COALESCE(
    (SELECT array_agg(DISTINCT em.generic_name) FROM extracted_medicines em WHERE em.analysis_id = a.id),
    '{}'
  ) AS medicine_names`;

/**
 * Executes the advanced prescription-analysis search. All SQL construction
 * lives here so controllers stay persistence-free.
 */
export async function searchAnalyses(
  {
    q,
    medicineName,
    patientName,
    doctorName,
    diagnosis,
    riskLevel,
    dateFrom,
    dateTo,
    tenantFilter = {},
    patientScopeId = null,
    page = 1,
    limit = 20,
  },
  dbPool = pool
) {
  const { hospitalId, platformAdmin, strictMode } = tenantFilter;
  const offset = (page - 1) * limit;
  const conditions = [];
  const values = [];
  let idx = 1;

  if (!platformAdmin && hospitalId) {
    values.push(hospitalId);
    conditions.push(
      strictMode
        ? `p.hospital_id = $${idx}`
        : `(p.hospital_id = $${idx} OR p.hospital_id IS NULL)`
    );
    idx++;
  }

  if (patientScopeId) {
    values.push(patientScopeId);
    conditions.push(`p.patient_id::text = $${idx++}`);
  }

  if (riskLevel) {
    conditions.push(`a.risk_level = $${idx++}`);
    values.push(riskLevel);
  }
  if (patientName) {
    conditions.push(`a.patient_name ILIKE $${idx++}`);
    values.push(`%${patientName}%`);
  }
  if (doctorName) {
    conditions.push(`a.doctor_name ILIKE $${idx++}`);
    values.push(`%${doctorName}%`);
  }
  if (diagnosis) {
    conditions.push(`a.diagnosis ILIKE $${idx++}`);
    values.push(`%${diagnosis}%`);
  }
  if (dateFrom) {
    conditions.push(`a.created_at >= $${idx++}`);
    values.push(dateFrom);
  }
  if (dateTo) {
    conditions.push(`a.created_at <= $${idx++}`);
    values.push(dateTo);
  }
  if (medicineName) {
    conditions.push(
      `EXISTS (SELECT 1 FROM extracted_medicines em WHERE em.analysis_id = a.id AND (em.generic_name ILIKE $${idx} OR em.matched_as ILIKE $${idx}))`
    );
    values.push(`%${medicineName}%`);
    idx++;
  }
  const baseWherePrefix = conditions.length ? `${conditions.join(' AND ')} AND ` : '';
  const hasFreeTextQ = Boolean(q);
  const useTopNUnion =
    hasFreeTextQ &&
    (process.env.SEARCH_STRATEGY || '').trim().toLowerCase() !== 'legacy' &&
    (process.env.SEARCH_USE_UNION || '').trim().toLowerCase() !== 'false';
  const useUnionCount =
    hasFreeTextQ &&
    (process.env.SEARCH_COUNT_STRATEGY || '').trim().toLowerCase() !== 'legacy' &&
    (process.env.SEARCH_USE_UNION_COUNT || '').trim().toLowerCase() !== 'false';

  let qIdx = null;
  if (hasFreeTextQ) {
    qIdx = idx;
    conditions.push(
      `(a.patient_name ILIKE $${idx} OR a.doctor_name ILIKE $${idx} OR a.diagnosis ILIKE $${idx}
        OR EXISTS (SELECT 1 FROM extracted_medicines em WHERE em.analysis_id = a.id AND em.generic_name ILIKE $${idx}))`
    );
    values.push(`%${q}%`);
    idx++;
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  let listQuery;
  let listParams;
  if (useTopNUnion) {
    const limitIdx = idx;
    const offsetIdx = idx + 1;
    const branchLimitIdx = idx + 2;
    const branchLimit = offset + limit;
    listQuery = `
      WITH top_candidates AS (
        (SELECT a.id, a.created_at FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.patient_name ILIKE $${qIdx} ORDER BY a.created_at DESC, a.id DESC LIMIT $${branchLimitIdx})
        UNION
        (SELECT a.id, a.created_at FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.doctor_name ILIKE $${qIdx} ORDER BY a.created_at DESC, a.id DESC LIMIT $${branchLimitIdx})
        UNION
        (SELECT a.id, a.created_at FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.diagnosis ILIKE $${qIdx} ORDER BY a.created_at DESC, a.id DESC LIMIT $${branchLimitIdx})
        UNION
        (SELECT DISTINCT a.id, a.created_at FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id JOIN extracted_medicines em ON em.analysis_id = a.id WHERE ${baseWherePrefix}em.generic_name ILIKE $${qIdx} ORDER BY a.created_at DESC, a.id DESC LIMIT $${branchLimitIdx})
      ),
      paged AS (
        SELECT id FROM top_candidates ORDER BY created_at DESC, id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}
      )
      SELECT ${SELECT_COLUMNS}
      FROM paged pg
      JOIN ai_analyses a ON a.id = pg.id
      JOIN prescriptions p ON p.id = a.prescription_id
      ORDER BY a.created_at DESC, a.id DESC
    `;
    listParams = [...values, limit, offset, branchLimit];
  } else {
    listQuery = `
      SELECT ${SELECT_COLUMNS}
      FROM ai_analyses a
      JOIN prescriptions p ON p.id = a.prescription_id
      ${whereClause}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $${idx} OFFSET $${idx + 1}
    `;
    listParams = [...values, limit, offset];
  }
  const countQuery = useUnionCount
    ? `
      WITH matched AS (
        SELECT a.id FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.patient_name ILIKE $${qIdx}
        UNION
        SELECT a.id FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.doctor_name ILIKE $${qIdx}
        UNION
        SELECT a.id FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id WHERE ${baseWherePrefix}a.diagnosis ILIKE $${qIdx}
        UNION
        SELECT a.id FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id JOIN extracted_medicines em ON em.analysis_id = a.id WHERE ${baseWherePrefix}em.generic_name ILIKE $${qIdx}
      )
      SELECT COUNT(*)::int AS total FROM matched
    `
    : `SELECT COUNT(*)::int AS total FROM ai_analyses a JOIN prescriptions p ON p.id = a.prescription_id ${whereClause}`;

  const [rows, count] = await Promise.all([
    dbPool.query(listQuery, listParams),
    dbPool.query(countQuery, values),
  ]);
  return { rows: rows.rows, total: count.rows[0].total };
}
