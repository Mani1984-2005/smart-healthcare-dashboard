// Part 3B validators. Kept separate from middleware/validate.js so Part
// 1-3A's validator file is never touched.
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../config/roles.js';
export { validateUuidParam } from './validate.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const KNOWN_ROLE_NAMES = new Set(Object.values(ROLES));
const SAFE_CREDENTIAL_ID_RE = /^[A-Za-z0-9._~+/=-]{1,255}$/;

function validateCredentialId(value) {
  return typeof value === 'string' && SAFE_CREDENTIAL_ID_RE.test(value);
}

export function validateBarcodeLookup(req, res, next) {
  const { barcode } = req.body || {};
  if (!barcode || typeof barcode !== 'string' || !barcode.trim()) {
    return next(AppError.badRequest('"barcode" is required.'));
  }
  next();
}

export function validateBarcodeRegister(req, res, next) {
  const { barcode, itemKey } = req.body || {};
  if (!barcode || typeof barcode !== 'string') return next(AppError.badRequest('"barcode" is required.'));
  if (!itemKey || typeof itemKey !== 'string') return next(AppError.badRequest('"itemKey" is required.'));
  next();
}

export function validateQrLookup(req, res, next) {
  const { token } = req.body || {};
  if (!token || typeof token !== 'string' || !token.trim()) {
    return next(AppError.badRequest('"token" is required.'));
  }
  next();
}

const APPROVAL_ENTITY_TYPES = new Set(['prescription', 'invoice', 'dispensation', 'lab_report', 'patient']);
export function validateApprovalCreate(req, res, next) {
  const b = req.body || {};
  if (!b.entityType || !APPROVAL_ENTITY_TYPES.has(b.entityType)) {
    return next(AppError.badRequest(`"entityType" must be one of: ${[...APPROVAL_ENTITY_TYPES].join(', ')}.`));
  }
  if (!b.entityId || !UUID_RE.test(b.entityId)) return next(AppError.badRequest('"entityId" must be a valid UUID.'));
  if (!b.action || typeof b.action !== 'string' || !b.action.trim()) {
    return next(AppError.badRequest('"action" is required (e.g. "dispense", "void_invoice").'));
  }
  next();
}

const APPROVAL_QUEUE_STATUSES = new Set(['pending', 'approved', 'rejected']);
export function validateApprovalQueueQuery(req, res, next) {
  const { status, entityType } = req.query || {};
  if (status !== undefined && status !== '' && !APPROVAL_QUEUE_STATUSES.has(status)) {
    return next(
      AppError.badRequest(`"status" must be one of: ${[...APPROVAL_QUEUE_STATUSES].join(', ')}.`)
    );
  }
  if (entityType !== undefined && entityType !== '' && !APPROVAL_ENTITY_TYPES.has(entityType)) {
    return next(
      AppError.badRequest(`"entityType" must be one of: ${[...APPROVAL_ENTITY_TYPES].join(', ')}.`)
    );
  }
  next();
}

const APPROVAL_DECISIONS = new Set(['approve', 'reject']);
export function validateApprovalDecision(req, res, next) {
  const { decision, note } = req.body || {};
  if (!APPROVAL_DECISIONS.has(decision)) {
    return next(AppError.badRequest(`"decision" must be one of: ${[...APPROVAL_DECISIONS].join(', ')}.`));
  }
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 2000)) {
    return next(AppError.badRequest('"note" must be a string of at most 2000 characters.'));
  }
  next();
}

export function validateApprovalEscalation(req, res, next) {
  const { note, newRequiredRole } = req.body || {};
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 2000)) {
    return next(AppError.badRequest('"note" must be a string of at most 2000 characters.'));
  }
  if (
    newRequiredRole !== undefined &&
    newRequiredRole !== null &&
    (typeof newRequiredRole !== 'string' || !KNOWN_ROLE_NAMES.has(newRequiredRole))
  ) {
    return next(
      AppError.badRequest(`"newRequiredRole" must be one of: ${[...KNOWN_ROLE_NAMES].join(', ')}.`)
    );
  }
  next();
}

const NOTIFICATION_CHANNELS = new Set(['in_app', 'email', 'sms', 'push']);
export function validateNotificationPreferences(req, res, next) {
  const b = req.body || {};
  if (b.channels && (!Array.isArray(b.channels) || b.channels.some((c) => !NOTIFICATION_CHANNELS.has(c)))) {
    return next(AppError.badRequest(`"channels" must be an array from: ${[...NOTIFICATION_CHANNELS].join(', ')}.`));
  }
  next();
}

export function validateBiometricRegisterVerify(req, res, next) {
  const b = req.body || {};
  if (!validateCredentialId(b.credentialId)) {
    return next(AppError.badRequest('"credentialId" is required and must be 1-255 URL-safe characters.'));
  }
  if (!b.publicKey || typeof b.publicKey !== 'string' || b.publicKey.length > 20000) {
    return next(AppError.badRequest('"publicKey" is required and must be a PEM string.'));
  }
  if (b.deviceLabel !== undefined && b.deviceLabel !== null && (typeof b.deviceLabel !== 'string' || b.deviceLabel.length > 150)) {
    return next(AppError.badRequest('"deviceLabel" must be a string of at most 150 characters.'));
  }
  next();
}

export function validateBiometricAuthVerify(req, res, next) {
  const b = req.body || {};
  if (!validateCredentialId(b.credentialId)) {
    return next(AppError.badRequest('"credentialId" is required and must be 1-255 URL-safe characters.'));
  }
  if (!b.challengeId || !UUID_RE.test(String(b.challengeId))) {
    return next(AppError.badRequest('"challengeId" must be a valid UUID.'));
  }
  if (typeof b.signature !== 'string' || !b.signature.trim() || b.signature.length > 10000) {
    return next(AppError.badRequest('"signature" is required.'));
  }
  next();
}

export function validateCredentialIdParam(req, res, next) {
  if (!validateCredentialId(req.params.credentialId)) {
    return next(AppError.badRequest('Invalid "credentialId" identifier.'));
  }
  next();
}

export function validateRoleNameParam(req, res, next) {
  const { roleName } = req.params;
  if (typeof roleName !== 'string' || !KNOWN_ROLE_NAMES.has(roleName)) {
    return next(AppError.badRequest(`Invalid "roleName". Allowed: ${[...KNOWN_ROLE_NAMES].join(', ')}.`));
  }
  next();
}

export function validateRoleAssignBody(req, res, next) {
  const { roleName } = req.body || {};
  if (typeof roleName !== 'string' || !KNOWN_ROLE_NAMES.has(roleName)) {
    return next(AppError.badRequest(`"roleName" must be one of: ${[...KNOWN_ROLE_NAMES].join(', ')}.`));
  }
  next();
}

export function validateClinicalAssistantQuery(req, res, next) {
  const { question, sessionId, prescriptionId, patientId, patientName } = req.body || {};
  if (!question || typeof question !== 'string' || !question.trim()) {
    return next(AppError.badRequest('"question" is required.'));
  }
  if (question.trim().length > 2000) {
    return next(AppError.badRequest('"question" must be under 2000 characters.'));
  }
  if (sessionId !== undefined && sessionId !== null && sessionId !== '' && !UUID_RE.test(String(sessionId))) {
    return next(AppError.badRequest('"sessionId" must be a valid UUID.'));
  }
  if (prescriptionId !== undefined && prescriptionId !== null && prescriptionId !== '' && !UUID_RE.test(String(prescriptionId))) {
    return next(AppError.badRequest('"prescriptionId" must be a valid UUID.'));
  }
  if (patientId !== undefined && patientId !== null && patientId !== '' && !UUID_RE.test(String(patientId))) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  if (patientName !== undefined && patientName !== null && (typeof patientName !== 'string' || patientName.length > 200)) {
    return next(AppError.badRequest('"patientName" must be a string of at most 200 characters.'));
  }
  next();
}

const VERSIONED_ENTITY_TYPES = new Set(Object.keys({
  patient: true,
  prescription: true,
  invoice: true,
  lab_report: true,
  dispensation: true,
}));

export function validateEntityTypeParam(req, res, next) {
  const entityType = req.params.entityType;
  if (!entityType || typeof entityType !== 'string' || !VERSIONED_ENTITY_TYPES.has(entityType)) {
    return next(
      AppError.badRequest(
        `"entityType" must be one of: ${[...VERSIONED_ENTITY_TYPES].join(', ')}.`
      )
    );
  }
  next();
}

export function validateVersionNumberParam(req, res, next) {
  const value = String(req.params.versionNumber ?? '');
  if (!POSITIVE_INT_RE.test(value)) {
    return next(AppError.badRequest('"versionNumber" must be a positive integer.'));
  }
  next();
}

export function validateVersionDiffQuery(req, res, next) {
  const { from, to } = req.query || {};
  if (!POSITIVE_INT_RE.test(String(from ?? '')) || !POSITIVE_INT_RE.test(String(to ?? ''))) {
    return next(AppError.badRequest('Query params "from" and "to" must be positive integers.'));
  }
  next();
}
