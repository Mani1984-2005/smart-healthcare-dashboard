import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/authorize.js';
import { PERMISSIONS } from '../config/roles.js';
import {
  validateUuidParam,
  validatePagination,
  validateInvoiceStatusUpdate,
  validateInvoiceListQuery,
  validateInvoiceCreate,
} from '../middleware/validate.js';
import {
  listInvoices,
  getBillingSummary,
  createInvoice,
  getInvoice,
  updateInvoiceStatus,
} from '../controllers/billing.controller.js';

const router = Router();

router.use(authenticate);

// Static paths MUST be registered before /:invoiceId to avoid route shadowing.
router.get('/invoices', requirePermission(PERMISSIONS.BILLING_READ), validatePagination, validateInvoiceListQuery, listInvoices);
router.get('/summary', requirePermission(PERMISSIONS.BILLING_READ), validateInvoiceListQuery, getBillingSummary);
router.post('/invoices', requirePermission(PERMISSIONS.BILLING_WRITE), validateInvoiceCreate, createInvoice);
router.get('/:invoiceId', requirePermission(PERMISSIONS.BILLING_READ), validateUuidParam('invoiceId'), getInvoice);
router.patch('/:invoiceId/status', requirePermission(PERMISSIONS.BILLING_WRITE), validateUuidParam('invoiceId'), validateInvoiceStatusUpdate, updateInvoiceStatus);

export default router;
