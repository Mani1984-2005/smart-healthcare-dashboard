import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import * as analyticsRepo from '../repositories/analytics.repository.js';
import {
  isPatientScopedCaller,
  requireVerifiedPatientId,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/analytics/dashboard
 * Tenant- and patient-scoped aggregated statistics across AI-analyzed
 * prescriptions, for the enterprise analytics dashboard.
 */
export const getAnalyticsDashboard = asyncHandler(async (req, res) => {
  const { hospitalId, platformAdmin, strictMode } = resolveTenantListContext(req);
  if (hospitalId && !UUID_RE.test(hospitalId)) {
    throw new AppError(
      'Access denied: invalid hospital tenant context.',
      403,
      'CROSS_TENANT_ACCESS'
    );
  }
  const patientId = isPatientScopedCaller(req) ? requireVerifiedPatientId(req) : null;

  const {
    totals: t,
    topMedicines,
    topInteractions,
    trend,
    recentHighRisk,
  } = await analyticsRepo.getDashboardAggregates({
    hospitalId,
    platformAdmin,
    strictMode,
    patientId,
  });

  await recordAudit({ action: 'ANALYTICS_VIEWED', ...auditContextFromRequest(req) });

  const riskMap = {
    low: t.risk_low,
    medium: t.risk_medium,
    high: t.risk_high,
    critical: t.risk_critical,
  };

  res.json({
    success: true,
    data: {
      totals: {
        totalPrescriptions: t.total_prescriptions,
        totalAnalyses: t.total_analyses,
        avgConfidence: Number(t.avg_confidence),
        totalAllergyWarnings: t.total_allergy_warnings,
        totalInteractions: t.total_interactions,
        totalDuplicates: t.total_duplicates,
        totalHighRiskMedicines: t.total_high_risk_medicines,
      },
      riskDistribution: riskMap,
      topMedicines: topMedicines.map((r) => ({ name: r.generic_name, count: r.count })),
      topInteractions: topInteractions.map((r) => ({
        medicineA: r.medicine_a,
        medicineB: r.medicine_b,
        severity: r.severity,
        count: r.count,
      })),
      analysesOverTime: trend.map((r) => ({ date: r.day, count: r.count })),
      recentHighRiskAnalyses: recentHighRisk.map((r) => ({
        analysisId: r.id,
        prescriptionId: r.prescription_id,
        patientName: r.patient_name,
        riskLevel: r.risk_level,
        originalFilename: r.original_filename,
        createdAt: r.created_at,
      })),
    },
  });
});
