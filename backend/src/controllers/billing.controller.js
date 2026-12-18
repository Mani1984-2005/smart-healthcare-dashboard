import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import {
  assertTenantOwnership,
  assertPrescriptionAccess,
  isPatientScopedCaller,
  requireVerifiedPatientId,
  resolveTenantListContext,
} from '../services/tenantGuard.service.js';
import * as billingService from '../services/billing.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';

function resolveInvoiceScope(req, requestedPatientId) {
  const tenant = resolveTenantListContext(req);
  if (isPatientScopedCaller(req)) {
    const verifiedPatientId = requireVerifiedPatientId(req);
    if (requestedPatientId && String(requestedPatientId) !== verifiedPatientId) {
      throw new AppError('Forbidden: patients cannot access another patient\'s invoices.', 403, 'FORBIDDEN');
    }
    return { ...tenant, patientId: verifiedPatientId };
  }
  return { ...tenant, patientId: requestedPatientId || null };
}

export const listInvoices = asyncHandler(async (req, res) => {
  const scope = resolveInvoiceScope(req, req.query?.patientId);
  if (scope.patientId && !isPatientScopedCaller(req)) {
    await assertPatientTenantAccess(req, scope.patientId);
  }
  const { page, limit } = req.pagination;
  const result = await billingService.listInvoices({
    hospitalId: scope.hospitalId,
    platformAdmin: scope.platformAdmin,
    strictMode: scope.strictMode,
    patientId: scope.patientId,
    status: req.query?.status || null,
    search: req.query?.search || null,
    limit,
    offset: (page - 1) * limit,
  });
  res.json({
    success: true,
    data: result.invoices,
    pagination: {
      page,
      limit,
      total: result.total,
      totalPages: Math.ceil(result.total / limit),
    },
  });
});

export const getBillingSummary = asyncHandler(async (req, res) => {
  const scope = resolveInvoiceScope(req, req.query?.patientId);
  if (scope.patientId && !isPatientScopedCaller(req)) {
    await assertPatientTenantAccess(req, scope.patientId);
  }
  const summary = await billingService.getBillingSummary({
    hospitalId: scope.hospitalId,
    platformAdmin: scope.platformAdmin,
    strictMode: scope.strictMode,
    patientId: scope.patientId,
  });
  res.json({ success: true, data: summary });
});

export const createInvoice = asyncHandler(async (req, res) => {
  if (isPatientScopedCaller(req)) {
    throw new AppError('Forbidden: patients cannot create invoices.', 403, 'FORBIDDEN');
  }
  const body = req.body;
  const patient = await assertPatientTenantAccess(req, body.patientId);
  if (body.prescriptionId) {
    const prescription = await assertPrescriptionAccess(req, body.prescriptionId, 'prescription');
    if (prescription.patient_id && String(prescription.patient_id) !== String(patient.id)) {
      throw new AppError('"prescriptionId" does not belong to the specified patient.', 400, 'BAD_REQUEST');
    }
  }
  const tenant = resolveTenantListContext(req);
  const hospitalId = tenant.hospitalId
    || (tenant.platformAdmin ? body.hospitalId || body.hospital_id || null : null)
    || patient.hospital_id
    || null;
  const { invoice, lineItems } = await billingService.createInvoice(body, { hospitalId });
  await recordAudit({
    prescriptionId: invoice.prescription_id,
    action: 'INVOICE_CREATED',
    details: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number, total: invoice.total_amount },
    ...auditContextFromRequest(req),
  });
  res.status(201).json({ success: true, data: billingService.serializeInvoice(invoice, lineItems) });
});

export const generateInvoice = asyncHandler(async (req, res) => {
  const { id: prescriptionId } = req.params;
  await assertPrescriptionAccess(req, prescriptionId, 'prescription record');
  const { taxRate, dueInDays, force } = req.body || {};
  const { invoice, lineItems, reused } = await billingService.generateInvoiceForPrescription(prescriptionId, {
    taxRate: taxRate !== undefined ? Number(taxRate) : undefined,
    dueInDays: dueInDays !== undefined ? Number(dueInDays) : undefined,
    force: Boolean(force),
  });

  if (!reused) {
    await recordAudit({
      prescriptionId,
      action: 'INVOICE_CREATED',
      details: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number, total: invoice.total_amount },
      ...auditContextFromRequest(req),
    });
  }

  res.status(reused ? 200 : 201).json({ success: true, reused, data: billingService.serializeInvoice(invoice, lineItems) });
});

export const getInvoice = asyncHandler(async (req, res) => {
  const patientScoped = isPatientScopedCaller(req);
  const verifiedPatientId = patientScoped ? requireVerifiedPatientId(req) : null;

  let result;
  try {
    result = await billingService.getInvoice(req.params.invoiceId);
  } catch (err) {
    if (patientScoped && err?.statusCode === 404) {
      throw new AppError('Forbidden: you are not authorized to access this invoice.', 403, 'FORBIDDEN');
    }
    throw err;
  }

  const { invoice, lineItems } = result;
  if (
    patientScoped &&
    (invoice.patient_id === null || invoice.patient_id === undefined || String(invoice.patient_id) !== verifiedPatientId)
  ) {
    throw new AppError('Forbidden: you are not authorized to access this invoice.', 403, 'FORBIDDEN');
  }

  assertTenantOwnership(req, invoice, 'invoice record');
  await recordAudit({
    prescriptionId: invoice.prescription_id,
    action: 'INVOICE_VIEWED',
    details: { invoiceId: invoice.id },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: billingService.serializeInvoice(invoice, lineItems) });
});

export const listPatientInvoices = asyncHandler(async (req, res) => {
  if (isPatientScopedCaller(req)) {
    const verifiedPatientId = requireVerifiedPatientId(req);
    if (String(req.params.patientId).trim() !== verifiedPatientId) {
      throw new AppError('Forbidden: patients cannot access another patient\'s invoices.', 403, 'FORBIDDEN');
    }
  }
  await assertPatientTenantAccess(req, req.params.patientId);
  const rows = await billingService.listPatientInvoices(req.params.patientId);
  res.json({ success: true, data: rows.map((r) => billingService.serializeInvoice(r)) });
});

export const updateInvoiceStatus = asyncHandler(async (req, res) => {
  const existing = await billingService.getInvoice(req.params.invoiceId);
  assertTenantOwnership(req, existing.invoice, 'invoice record');
  const invoice = await billingService.updateInvoiceStatus(req.params.invoiceId, req.body);
  await recordAudit({
    prescriptionId: invoice.prescription_id,
    action: 'INVOICE_STATUS_CHANGED',
    details: { invoiceId: invoice.id, status: invoice.status },
    ...auditContextFromRequest(req),
  });
  res.json({ success: true, data: billingService.serializeInvoice(invoice) });
});
