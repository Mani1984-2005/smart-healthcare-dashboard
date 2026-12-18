import pool from '../config/db.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import {
  isPatientScopedCaller,
  requireVerifiedPatientId,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';

const VALID_RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/search
 * Advanced search across AI-analyzed prescriptions.
 *
 * Query params (all optional, combinable):
 *   q            - free text, matched against patient/doctor/diagnosis/medicine names
 *   medicineName - filter to analyses containing this medicine (generic or brand)
 *   patientName  - filter by patient name (partial match)
 *   doctorName   - filter by doctor name (partial match)
 *   diagnosis    - filter by diagnosis text (partial match)
 *   riskLevel    - low | medium | high | critical
 *   dateFrom     - ISO date, inclusive
 *   dateTo       - ISO date, inclusive
 *   page, limit  - pagination
 */
export const advancedSearch = asyncHandler(async (req, res) => {
  const {
    q,
    medicineName,
    patientName,
    doctorName,
    diagnosis,
    riskLevel,
    dateFrom,
    dateTo,
  } = req.query;

  let page = parseInt(req.query.page, 10);
  let limit = parseInt(req.query.limit, 10);
  if (Number.isNaN(page) || page < 1) page = 1;
  if (Number.isNaN(limit) || limit < 1) limit = 20;
  if (limit > 100) limit = 100;
  const offset = (page - 1) * limit;

  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);
  if (hospitalId && !UUID_RE.test(hospitalId)) {
    throw new AppError(
      'Access denied: invalid hospital tenant context.',
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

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

  if (isPatientScopedCaller(req)) {
    const patientId = requireVerifiedPatientId(req);
    values.push(patientId);
    conditions.push(`p.patient_id::text = $${idx++}`);
  }

  if (riskLevel && VALID_RISK_LEVELS.has(riskLevel)) {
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
  const selectColumns = `
      a.id, a.prescription_id, a.patient_name, a.doctor_name, a.diagnosis,
      a.risk_level, a.overall_confidence, a.medicines_count, a.interactions_count,
      a.allergy_warnings_count, a.high_risk_count, a.created_at,
      p.original_filename,
      COALESCE(
        (SELECT array_agg(DISTINCT em.generic_name) FROM extracted_medicines em WHERE em.analysis_id = a.id),
        '{}'
      ) AS medicine_names`;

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
      SELECT ${selectColumns}
      FROM paged pg
      JOIN ai_analyses a ON a.id = pg.id
      JOIN prescriptions p ON p.id = a.prescription_id
      ORDER BY a.created_at DESC, a.id DESC
    `;
    listParams = [...values, limit, offset, branchLimit];
  } else {
    listQuery = `
      SELECT ${selectColumns}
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
    pool.query(listQuery, listParams),
    pool.query(countQuery, values),
  ]);

  await recordAudit({
    action: 'SEARCH_PERFORMED',
    details: { q, medicineName, patientName, doctorName, diagnosis, riskLevel, resultCount: rows.rows.length },
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: rows.rows.map((r) => ({
      analysisId: r.id,
      prescriptionId: r.prescription_id,
      originalFilename: r.original_filename,
      patientName: r.patient_name,
      doctorName: r.doctor_name,
      diagnosis: r.diagnosis,
      riskLevel: r.risk_level,
      overallConfidence: r.overall_confidence !== null ? Number(r.overall_confidence) : null,
      medicinesCount: r.medicines_count,
      interactionsCount: r.interactions_count,
      allergyWarningsCount: r.allergy_warnings_count,
      highRiskCount: r.high_risk_count,
      medicineNames: r.medicine_names,
      createdAt: r.created_at,
    })),
    pagination: {
      page,
      limit,
      total: count.rows[0].total,
      totalPages: Math.ceil(count.rows[0].total / limit),
    },
  });
});
