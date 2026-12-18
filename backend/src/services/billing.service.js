import pool from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import {
  beginTransaction,
  commitTransaction,
  rollbackTransaction,
} from '../db/transaction.js';
import * as billingRepo from '../repositories/billing.repository.js';
import * as patientsRepo from '../repositories/patients.repository.js';
import * as pharmacyRepo from '../repositories/pharmacy.repository.js';

const DEFAULT_TAX_RATE = 0; // overridable per-invoice; kept explicit rather than hidden magic

/**
 * Generates an invoice for a prescription: one line item per AI-extracted
 * medicine (priced from price_list, falling back to a default unit price),
 * plus a standard consultation fee. Idempotent per prescription unless
 * `force` is passed — re-running otherwise returns the existing invoice.
 */
export async function generateInvoiceForPrescription(prescriptionId, { taxRate = DEFAULT_TAX_RATE, dueInDays = 30, force = false } = {}) {
  const prescription = await billingRepo.findPrescriptionForBilling(prescriptionId);
  if (!prescription) throw AppError.notFound('Prescription not found');

  if (!prescription.patient_id) {
    throw AppError.conflict('Prescription is not linked to a patient yet. Link it before billing.');
  }

  if (!force) {
    const existing = await billingRepo.findExistingInvoiceForPrescription(prescriptionId);
    if (existing) return { invoice: existing, lineItems: await billingRepo.findLineItemsByInvoice(existing.id), reused: true };
  }

  const medicines = await pharmacyRepo.findExtractedMedicinesForPrescription(prescriptionId);

  const client = await pool.connect();
  try {
    await beginTransaction(client);

    const invoiceNumber = await billingRepo.nextInvoiceNumber(client);
    const lineItemDrafts = [];

    const consultationPrice = await billingRepo.findPriceForItem('service', 'consultation_standard', client);
    lineItemDrafts.push({
      itemType: 'service',
      referenceId: null,
      description: 'Standard Consultation Fee',
      quantity: 1,
      unitPrice: Number(consultationPrice?.unit_price ?? 25),
    });

    const defaultMedPrice = await billingRepo.findPriceForItem('medicine', 'medicine_default', client);
    for (const med of medicines) {
      const priced = await billingRepo.findPriceForItem('medicine', med.medicine_key, client);
      const unitPrice = Number(priced?.unit_price ?? defaultMedPrice?.unit_price ?? 5);
      lineItemDrafts.push({
        itemType: 'medicine',
        referenceId: med.id,
        description: `${med.generic_name}${med.dosage ? ` (${med.dosage})` : ''}`,
        quantity: 1,
        unitPrice,
      });
    }

    const subtotal = lineItemDrafts.reduce((sum, li) => sum + li.quantity * li.unitPrice, 0);
    const taxAmount = Number((subtotal * taxRate).toFixed(2));
    const total = Number((subtotal + taxAmount).toFixed(2));
    const dueDate = new Date(Date.now() + dueInDays * 86400000).toISOString().slice(0, 10);

    const invoice = await billingRepo.insertInvoice(
      {
        invoiceNumber,
        patientId: prescription.patient_id,
        prescriptionId,
        status: 'pending',
        currency: 'USD',
        subtotalAmount: subtotal,
        taxRate,
        taxAmount,
        discountAmount: 0,
        totalAmount: total,
        dueDate,
        notes: null,
        hospitalId: prescription.hospital_id ?? null,
      },
      client
    );

    const lineItems = [];
    for (const draft of lineItemDrafts) {
      const li = await billingRepo.insertLineItem(
        { invoiceId: invoice.id, ...draft, amount: Number((draft.quantity * draft.unitPrice).toFixed(2)) },
        client
      );
      lineItems.push(li);
    }

    await commitTransaction(client);
    return { invoice, lineItems, reused: false };
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

export async function getInvoice(id) {
  const invoice = await billingRepo.findInvoiceByIdWithPatient(id);
  if (!invoice) throw AppError.notFound('Invoice not found');
  const lineItems = await billingRepo.findLineItemsByInvoice(id);
  return { invoice, lineItems };
}

export async function listPatientInvoices(patientId) {
  const patient = await patientsRepo.findPatientById(patientId);
  if (!patient) throw AppError.notFound('Patient not found');
  return billingRepo.listInvoicesByPatient(patientId);
}

export async function listInvoices(filters) {
  const result = await billingRepo.listInvoices(filters);
  return {
    invoices: result.rows.map((row) => serializeInvoice(row)),
    total: result.total,
  };
}

export async function getBillingSummary(filters) {
  const row = await billingRepo.summarizeInvoices(filters);
  const collected = Number(row.collected);
  const outstanding = Number(row.outstanding);
  const billed = Number(row.billed);
  const collectionRate = billed > 0 ? Number(((collected / billed) * 100).toFixed(1)) : 0;
  return {
    collected,
    collectedDelta: 0,
    outstanding,
    outstandingDelta: 0,
    collectionRate,
    collectionRateDelta: 0,
    avgDaysToPay: Number(row.avg_days_to_pay),
    avgDaysToPayDelta: 0,
    billed,
    invoiceCount: Number(row.invoice_count),
    currency: 'USD',
  };
}

export async function createInvoice(input, { hospitalId = null } = {}) {
  const patient = await patientsRepo.findPatientById(input.patientId);
  if (!patient) throw AppError.notFound('Patient not found');

  const lineDrafts = input.lineItems.map((item) => {
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    return {
      itemType: item.itemType || 'other',
      referenceId: item.referenceId ?? null,
      description: item.description.trim(),
      quantity,
      unitPrice,
      amount: Number((quantity * unitPrice).toFixed(2)),
    };
  });
  const subtotal = Number(lineDrafts.reduce((sum, li) => sum + li.amount, 0).toFixed(2));
  const discountAmount = Math.min(subtotal, Number(input.discountAmount ?? 0));
  const taxable = subtotal - discountAmount;
  const taxRate = Number(input.taxRate ?? 0);
  const taxAmount = Number((taxable * taxRate).toFixed(2));
  const totalAmount = Number((taxable + taxAmount).toFixed(2));

  const client = await pool.connect();
  try {
    await beginTransaction(client);
    const invoiceNumber = await billingRepo.nextInvoiceNumber(client);
    const invoice = await billingRepo.insertInvoice(
      {
        invoiceNumber,
        patientId: input.patientId,
        prescriptionId: input.prescriptionId ?? null,
        status: input.status || 'pending',
        currency: input.currency || 'USD',
        subtotalAmount: subtotal,
        taxRate,
        taxAmount,
        discountAmount,
        totalAmount,
        dueDate: input.dueDate ?? null,
        notes: input.notes ?? null,
        hospitalId: hospitalId ?? patient.hospital_id ?? null,
      },
      client
    );
    const lineItems = [];
    for (const draft of lineDrafts) {
      lineItems.push(await billingRepo.insertLineItem({ invoiceId: invoice.id, ...draft }, client));
    }
    await commitTransaction(client);
    return { invoice: { ...invoice, patient_name: patient.full_name, patient_mrn: patient.mrn }, lineItems };
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

export async function updateInvoiceStatus(id, { status, amountPaid }) {
  const existing = await billingRepo.findInvoiceById(id);
  if (!existing) throw AppError.notFound('Invoice not found');

  const validTransitions = {
    draft: ['pending', 'void'],
    pending: ['paid', 'partially_paid', 'void'],
    partially_paid: ['paid', 'void'],
    paid: ['refunded'],
    void: [],
    refunded: [],
  };
  if (status && !validTransitions[existing.status]?.includes(status)) {
    throw AppError.conflict(`Cannot transition invoice from "${existing.status}" to "${status}".`);
  }

  return billingRepo.updateInvoiceStatus(id, { status, amountPaid });
}

export function serializeInvoice(invoice, lineItems = []) {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoice_number,
    patientId: invoice.patient_id,
    patientName: invoice.patient_name ?? null,
    patientMrn: invoice.patient_mrn ?? null,
    prescriptionId: invoice.prescription_id,
    status: invoice.status,
    currency: invoice.currency,
    subtotalAmount: Number(invoice.subtotal_amount),
    taxRate: Number(invoice.tax_rate),
    taxAmount: Number(invoice.tax_amount),
    discountAmount: Number(invoice.discount_amount),
    totalAmount: Number(invoice.total_amount),
    amountPaid: Number(invoice.amount_paid),
    dueDate: invoice.due_date,
    notes: invoice.notes,
    createdAt: invoice.created_at,
    updatedAt: invoice.updated_at,
    lineItems: lineItems.map((li) => ({
      id: li.id,
      itemType: li.item_type,
      referenceId: li.reference_id,
      description: li.description,
      quantity: Number(li.quantity),
      unitPrice: Number(li.unit_price),
      amount: Number(li.amount),
    })),
  };
}
