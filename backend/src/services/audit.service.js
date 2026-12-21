import pool from '../config/db.js';
import { logger } from '../utils/logger.js';

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let auditFailureCount = 0;

export function getAuditFailureCount() {
  return auditFailureCount;
}

export function __resetAuditMetricsForTests() {
  auditFailureCount = 0;
}

/**
 * Records an immutable audit trail entry. Never throws — audit logging
 * must not break the primary request flow, so failures are counted and logged
 * in a PHI-safe manner.
 */
export async function recordAudit(
  {
    userId = SYSTEM_USER_ID,
    prescriptionId = null,
    action,
    details = {},
    ipAddress = null,
    userAgent = null,
    hospitalId = null,
  },
  dbPool = pool
) {
  const safeHospitalId =
    typeof hospitalId === 'string' && UUID_RE.test(hospitalId.trim())
      ? hospitalId.trim()
      : null;

  try {
    await dbPool.query(
      `INSERT INTO audit_logs (user_id, prescription_id, action, details, ip_address, user_agent, hospital_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, prescriptionId, action, JSON.stringify(details), ipAddress, userAgent, safeHospitalId]
    );
    return true;
  } catch (err) {
    auditFailureCount += 1;
    logger.error('Failed to record audit log', {
      action,
      hasHospitalId: Boolean(safeHospitalId),
      failureCount: auditFailureCount,
      error: err.message,
    });
    return false;
  }
}

export function auditContextFromRequest(req) {
  return {
    ipAddress: req?.ip ?? null,
    userAgent: req?.headers?.['user-agent'] ?? null,
    hospitalId: req?.hospitalId ?? null,
  };
}
