import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../utils/AppError.js';
import { recordAudit, auditContextFromRequest } from '../services/audit.service.js';
import { assertTenantOwnership } from '../services/tenantGuard.service.js';
import * as billingService from '../services/billing.service.js';
import { assertPatientTenantAccess } from '../services/patients.service.js';

const STAFF_ROLES = new Set([
  'platform_admin',
  'hospital_admin',
  'admin',
  'doctor',
  'nurse',
  'pharmacist',
  'lab_technician',
  'radiologist',
  'billing_clerk',
  'billing_staff',
  'receptionist',
  'auditor',
  'system',
]);

function isPatientScopedCaller(req) {
  const roles = req?.roles;
  if (!Array.isArray(roles) || roles.length === 0) return true;
  return !roles.some((r) => STAFF_ROLES.has(String(r).toLowerCase()));
}

function requireVerifiedPatientId(req) {
  const pid = req?.user?.patientId ?? req?.user?.patient_id ?? null;
  if (pid === null || pid === undefined || String(pid).trim() === '') {
    throw new AppError('Forbidden: verified patient identity is required.', 403, 'FORBIDDEN');
  }
  return String(pid).trim();
}

export const generateInvoice = asyncHandler(async (req, res) => {
  const { id: prescriptionId } = req.params;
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
