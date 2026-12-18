import { AppError } from '../utils/AppError.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POS_INT_RE = /^[1-9]\d*$/;
const SAFE_TEXT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function validateEntityIdParam(paramName, { allowUuid = true, allowInt = true, allowText = false } = {}) {
  return (req, res, next) => {
    const value = String(req.params[paramName] ?? '').trim();
    const ok =
      (allowUuid && UUID_RE.test(value)) ||
      (allowInt && POS_INT_RE.test(value)) ||
      (allowText && SAFE_TEXT_ID_RE.test(value));
    if (!value || !ok) {
      return next(AppError.badRequest(`Invalid "${paramName}" identifier.`));
    }
    next();
  };
}

export function validateUploadRequest(req, res, next) {
  if (!req.file) {
    return next(AppError.badRequest('No file was uploaded. Attach a field named "prescription".'));
  }

  const allowedSources = new Set(['image', 'pdf', 'camera']);
  const source = req.body.uploadSource || 'image';
  if (!allowedSources.has(source)) {
    return next(AppError.badRequest(`Invalid uploadSource "${source}". Must be one of: image, pdf, camera.`));
  }
  req.body.uploadSource = source;
  next();
}

export function validateUuidParam(paramName) {
  return (req, res, next) => {
    const value = req.params[paramName];
    if (!value || !UUID_RE.test(value)) {
      return next(AppError.badRequest(`Invalid "${paramName}" — must be a valid UUID.`));
    }
    next();
  };
}

export function validateAnalyzeRequest(req, res, next) {
  const body = req.body || {};
  let { knownAllergies } = body;

  if (knownAllergies === undefined || knownAllergies === null) {
    knownAllergies = [];
  } else if (typeof knownAllergies === 'string') {
    knownAllergies = knownAllergies.split(',').map((a) => a.trim()).filter(Boolean);
  } else if (!Array.isArray(knownAllergies)) {
    return next(AppError.badRequest('"knownAllergies" must be an array of strings or a comma-separated string.'));
  }

  if (knownAllergies.some((a) => typeof a !== 'string')) {
    return next(AppError.badRequest('Every entry in "knownAllergies" must be a string.'));
  }

  req.body.knownAllergies = knownAllergies.slice(0, 20);
  next();
}

export function validatePagination(req, res, next) {
  const rawPage = req.query.page;
  const rawLimit = req.query.limit;
  const page = rawPage === undefined || rawPage === '' ? 1 : Number(rawPage);
  const limit = rawLimit === undefined || rawLimit === '' ? 20 : Number(rawLimit);

  if (!Number.isInteger(page) || page < 1) {
    return next(AppError.badRequest('"page" must be a positive integer.'));
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return next(AppError.badRequest('"limit" must be an integer between 1 and 100.'));
  }

  req.pagination = { page, limit, offset: (page - 1) * limit };
  next();
}

const TIMELINE_EVENT_TYPES = new Set([
  'prescription_uploaded',
  'ai_analysis_completed',
  'pharmacy_dispensation',
  'lab_report',
  'billing_invoice',
]);

export function validateTimelineQuery(req, res, next) {
  const { types } = req.query || {};
  if (types === undefined || types === '') return next();
  if (typeof types !== 'string') {
    return next(AppError.badRequest('"types" must be a comma-separated list of event types.'));
  }
  const parsed = types.split(',').map((t) => t.trim()).filter(Boolean);
  if (parsed.length === 0 || parsed.some((t) => !TIMELINE_EVENT_TYPES.has(t))) {
    return next(
      AppError.badRequest(`Invalid "types". Allowed: ${[...TIMELINE_EVENT_TYPES].join(', ')}.`)
    );
  }
  req.query.types = parsed.join(',');
  next();
}

// ---------------------------------------------------------------------
// Part 3A — Core Enterprise Integration validators
// ---------------------------------------------------------------------

const GENDERS = new Set(['male', 'female', 'other', 'unspecified']);

export function validatePatientCreate(req, res, next) {
  const b = req.body || {};
  if (!b.fullName || typeof b.fullName !== 'string' || !b.fullName.trim()) {
    return next(AppError.badRequest('"fullName" is required.'));
  }
  if (b.gender && !GENDERS.has(b.gender)) {
    return next(AppError.badRequest(`Invalid "gender". Must be one of: ${[...GENDERS].join(', ')}.`));
  }
  if (b.knownAllergies && !Array.isArray(b.knownAllergies)) {
    return next(AppError.badRequest('"knownAllergies" must be an array of strings.'));
  }
  if (b.chronicConditions && !Array.isArray(b.chronicConditions)) {
    return next(AppError.badRequest('"chronicConditions" must be an array of strings.'));
  }
  next();
}

export function validatePatientUpdate(req, res, next) {
  const b = req.body || {};
  if (b.fullName !== undefined && (typeof b.fullName !== 'string' || !b.fullName.trim())) {
    return next(AppError.badRequest('"fullName" must be a non-empty string.'));
  }
  if (b.gender !== undefined && !GENDERS.has(b.gender)) {
    return next(AppError.badRequest(`Invalid "gender". Must be one of: ${[...GENDERS].join(', ')}.`));
  }
  if (b.knownAllergies !== undefined && !Array.isArray(b.knownAllergies)) {
    return next(AppError.badRequest('"knownAllergies" must be an array of strings.'));
  }
  if (b.chronicConditions !== undefined && !Array.isArray(b.chronicConditions)) {
    return next(AppError.badRequest('"chronicConditions" must be an array of strings.'));
  }
  if (b.isActive !== undefined && typeof b.isActive !== 'boolean') {
    return next(AppError.badRequest('"isActive" must be a boolean.'));
  }
  next();
}

export function validateDispenseRequest(req, res, next) {
  const b = req.body || {};
  if (!b.medicineName || typeof b.medicineName !== 'string' || !b.medicineName.trim()) {
    return next(AppError.badRequest('"medicineName" is required.'));
  }
  if (b.quantityDispensed === undefined || Number.isNaN(Number(b.quantityDispensed)) || Number(b.quantityDispensed) < 0) {
    return next(AppError.badRequest('"quantityDispensed" must be a non-negative number.'));
  }
  next();
}

const DISPENSATION_STATUSES = new Set(['pending', 'partially_dispensed', 'dispensed', 'rejected', 'cancelled']);

export function validateDispensationUpdate(req, res, next) {
  const b = req.body || {};
  if (
    b.status === undefined &&
    b.quantityDispensed === undefined &&
    b.dispensedBy === undefined &&
    b.dispensedAt === undefined &&
    b.notes === undefined
  ) {
    return next(AppError.badRequest('At least one updatable field is required.'));
  }
  if (b.status !== undefined && !DISPENSATION_STATUSES.has(b.status)) {
    return next(AppError.badRequest(`Invalid "status". Must be one of: ${[...DISPENSATION_STATUSES].join(', ')}.`));
  }
  if (
    b.quantityDispensed !== undefined &&
    (!Number.isFinite(Number(b.quantityDispensed)) || Number(b.quantityDispensed) < 0)
  ) {
    return next(AppError.badRequest('"quantityDispensed" must be a non-negative number.'));
  }
  if (b.dispensedBy !== undefined && b.dispensedBy !== null && (typeof b.dispensedBy !== 'string' || b.dispensedBy.length > 150)) {
    return next(AppError.badRequest('"dispensedBy" must be a string up to 150 characters.'));
  }
  if (
    b.dispensedAt !== undefined &&
    b.dispensedAt !== null &&
    (typeof b.dispensedAt !== 'string' || Number.isNaN(Date.parse(b.dispensedAt)))
  ) {
    return next(AppError.badRequest('"dispensedAt" must be a valid ISO date string.'));
  }
  if (b.notes !== undefined && b.notes !== null && (typeof b.notes !== 'string' || b.notes.length > 2000)) {
    return next(AppError.badRequest('"notes" must be a string up to 2000 characters.'));
  }
  next();
}

export function validatePrescriptionListQuery(req, res, next) {
  const { patientId } = req.query || {};
  if (patientId !== undefined && patientId !== '' && !UUID_RE.test(String(patientId))) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  next();
}

const ABNORMAL_FLAGS = new Set(['normal', 'low', 'high', 'critical_low', 'critical_high']);

export function validateLabReportCreate(req, res, next) {
  const b = req.body || {};
  if (!b.patientId || !UUID_RE.test(b.patientId)) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  if (!b.testName || typeof b.testName !== 'string' || !b.testName.trim()) {
    return next(AppError.badRequest('"testName" is required.'));
  }
  if (b.resultValue === undefined || b.resultValue === null || String(b.resultValue).trim() === '') {
    return next(AppError.badRequest('"resultValue" is required.'));
  }
  if (b.abnormalFlag && !ABNORMAL_FLAGS.has(b.abnormalFlag)) {
    return next(AppError.badRequest(`Invalid "abnormalFlag". Must be one of: ${[...ABNORMAL_FLAGS].join(', ')}.`));
  }
  if (b.prescriptionId && !UUID_RE.test(b.prescriptionId)) {
    return next(AppError.badRequest('"prescriptionId" must be a valid UUID.'));
  }
  if (b.reportDate !== undefined && b.reportDate !== null && b.reportDate !== '' && !isValidIsoDate(b.reportDate)) {
    return next(AppError.badRequest('"reportDate" must be a valid ISO date (YYYY-MM-DD).'));
  }
  next();
}

const INVOICE_STATUSES = new Set(['draft', 'pending', 'paid', 'partially_paid', 'void', 'refunded']);
const INVOICE_LINE_ITEM_TYPES = new Set(['consultation', 'medicine', 'lab_test', 'procedure', 'other']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isFiniteNonNegative(value) {
  const num = Number(value);
  return value !== '' && value !== null && value !== undefined && Number.isFinite(num) && num >= 0;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

const SEARCH_RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical']);

export function validateSearchQuery(req, res, next) {
  const q = req.query || {};
  const stringFields = [
    ['q', 200],
    ['medicineName', 150],
    ['patientName', 150],
    ['doctorName', 150],
    ['diagnosis', 300],
  ];
  for (const [field, maxLen] of stringFields) {
    const value = q[field];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || value.length > maxLen) {
      return next(AppError.badRequest(`"${field}" must be a string up to ${maxLen} characters.`));
    }
  }
  if (q.riskLevel !== undefined && q.riskLevel !== '') {
    if (typeof q.riskLevel !== 'string' || !SEARCH_RISK_LEVELS.has(q.riskLevel)) {
      return next(
        AppError.badRequest(`Invalid "riskLevel". Must be one of: ${[...SEARCH_RISK_LEVELS].join(', ')}.`)
      );
    }
  }
  for (const field of ['dateFrom', 'dateTo']) {
    const value = q[field];
    if (value === undefined || value === '') continue;
    if (!isValidIsoDate(value)) {
      return next(AppError.badRequest(`"${field}" must be a valid ISO date (YYYY-MM-DD).`));
    }
  }
  if (isValidIsoDate(q.dateFrom) && isValidIsoDate(q.dateTo) && q.dateFrom > q.dateTo) {
    return next(AppError.badRequest('"dateFrom" must be on or before "dateTo".'));
  }
  next();
}

export function validateInvoiceStatusUpdate(req, res, next) {
  const b = req.body || {};
  if (!b.status && b.amountPaid === undefined) {
    return next(AppError.badRequest('At least one of "status" or "amountPaid" is required.'));
  }
  if (b.status !== undefined && !INVOICE_STATUSES.has(b.status)) {
    return next(AppError.badRequest(`Invalid "status". Must be one of: ${[...INVOICE_STATUSES].join(', ')}.`));
  }
  if (b.amountPaid !== undefined && (!Number.isFinite(Number(b.amountPaid)) || Number(b.amountPaid) < 0)) {
    return next(AppError.badRequest('"amountPaid" must be a non-negative number.'));
  }
  next();
}

export function validateInvoiceListQuery(req, res, next) {
  const { patientId, status, search } = req.query || {};
  if (patientId !== undefined && patientId !== '' && !UUID_RE.test(String(patientId))) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  if (status !== undefined && status !== '' && !INVOICE_STATUSES.has(String(status))) {
    return next(AppError.badRequest(`Invalid "status". Must be one of: ${[...INVOICE_STATUSES].join(', ')}.`));
  }
  if (search !== undefined && (typeof search !== 'string' || search.length > 120)) {
    return next(AppError.badRequest('"search" must be a string up to 120 characters.'));
  }
  next();
}

export function validateInvoiceCreate(req, res, next) {
  const b = req.body || {};
  if (!b.patientId || !UUID_RE.test(String(b.patientId))) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  if (b.prescriptionId !== undefined && b.prescriptionId !== null && !UUID_RE.test(String(b.prescriptionId))) {
    return next(AppError.badRequest('"prescriptionId" must be a valid UUID.'));
  }
  if (b.status !== undefined && !INVOICE_STATUSES.has(b.status)) {
    return next(AppError.badRequest(`Invalid "status". Must be one of: ${[...INVOICE_STATUSES].join(', ')}.`));
  }
  if (b.currency !== undefined && (typeof b.currency !== 'string' || !/^[A-Z]{3}$/.test(b.currency))) {
    return next(AppError.badRequest('"currency" must be a 3-letter ISO code.'));
  }
  if (b.taxRate !== undefined && (!Number.isFinite(Number(b.taxRate)) || Number(b.taxRate) < 0 || Number(b.taxRate) > 1)) {
    return next(AppError.badRequest('"taxRate" must be a number between 0 and 1.'));
  }
  if (b.discountAmount !== undefined && !isFiniteNonNegative(b.discountAmount)) {
    return next(AppError.badRequest('"discountAmount" must be a non-negative number.'));
  }
  if (b.dueDate !== undefined && b.dueDate !== null && !isValidIsoDate(b.dueDate)) {
    return next(AppError.badRequest('"dueDate" must be a valid ISO date (YYYY-MM-DD).'));
  }
  if (b.notes !== undefined && b.notes !== null && (typeof b.notes !== 'string' || b.notes.length > 2000)) {
    return next(AppError.badRequest('"notes" must be a string up to 2000 characters.'));
  }
  if (!Array.isArray(b.lineItems) || b.lineItems.length === 0 || b.lineItems.length > 100) {
    return next(AppError.badRequest('"lineItems" must be a non-empty array of up to 100 items.'));
  }
  for (let i = 0; i < b.lineItems.length; i += 1) {
    const item = b.lineItems[i] || {};
    if (!item.description || typeof item.description !== 'string' || !item.description.trim() || item.description.length > 300) {
      return next(AppError.badRequest(`"lineItems[${i}].description" is required and must be up to 300 characters.`));
    }
    if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0) {
      return next(AppError.badRequest(`"lineItems[${i}].quantity" must be a positive number.`));
    }
    if (!isFiniteNonNegative(item.unitPrice)) {
      return next(AppError.badRequest(`"lineItems[${i}].unitPrice" must be a non-negative number.`));
    }
    if (item.itemType !== undefined && !INVOICE_LINE_ITEM_TYPES.has(item.itemType)) {
      return next(AppError.badRequest(`Invalid "lineItems[${i}].itemType". Must be one of: ${[...INVOICE_LINE_ITEM_TYPES].join(', ')}.`));
    }
    if (item.referenceId !== undefined && item.referenceId !== null && !UUID_RE.test(String(item.referenceId))) {
      return next(AppError.badRequest(`"lineItems[${i}].referenceId" must be a valid UUID.`));
    }
  }
  next();
}

export function validateLinkPatientRequest(req, res, next) {
  const b = req.body || {};
  if (!b.patientId || !UUID_RE.test(b.patientId)) {
    return next(AppError.badRequest('"patientId" must be a valid UUID.'));
  }
  next();
}
