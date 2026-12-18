import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import {
  isPatientScopedCaller,
  requireVerifiedPatientId,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';
import { searchAnalyses } from '../repositories/search.repository.js';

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

  const { page, limit } = req.pagination || { page: 1, limit: 20 };

  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);
  if (hospitalId && !UUID_RE.test(hospitalId)) {
    throw new AppError(
      'Access denied: invalid hospital tenant context.',
      403,
      'CROSS_TENANT_ACCESS'
    );
  }

  const patientScopeId = isPatientScopedCaller(req) ? requireVerifiedPatientId(req) : null;
  if (riskLevel && !VALID_RISK_LEVELS.has(riskLevel)) {
    throw AppError.badRequest('Invalid "riskLevel". Must be one of: low, medium, high, critical.');
  }

  const { rows, total } = await searchAnalyses({
    q,
    medicineName,
    patientName,
    doctorName,
    diagnosis,
    riskLevel,
    dateFrom,
    dateTo,
    tenantFilter: { hospitalId, platformAdmin, strictMode },
    patientScopeId,
    page,
    limit,
  });

  await recordAudit({
    action: 'SEARCH_PERFORMED',
    details: { q, medicineName, patientName, doctorName, diagnosis, riskLevel, resultCount: rows.length },
    ...auditContextFromRequest(req),
  });

  res.json({
    success: true,
    data: rows.map((r) => ({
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
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});
