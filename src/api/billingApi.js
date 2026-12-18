// src/api/billingApi.js
// Shared API client wrapper for the billing UI. Uses the in-memory Bearer
// token and standard error envelope handling from ./client.js.

import { apiClient } from './client.js';

function cleanParams(filters = {}) {
  const params = {};
  for (const [key, value] of Object.entries(filters || {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || trimmed === 'All' || trimmed === 'All payers') continue;
      params[key] = trimmed;
    } else {
      params[key] = value;
    }
  }
  return params;
}

export const fetchInvoices = async (filters = {}, config = {}) => {
  const params = cleanParams(filters);
  const { data } = await apiClient.get('/billing/invoices', {
    ...config,
    ...(Object.keys(params).length ? { params } : {}),
  });
  return Array.isArray(data.data) ? data.data : [];
};

export const fetchBillingSummary = async (config = {}) => {
  const { data } = await apiClient.get('/billing/summary', config);
  return data.data ?? {};
};

export const createInvoice = async (invoice, config = {}) => {
  const { data } = await apiClient.post('/billing/invoices', invoice, config);
  return data.data;
};

export const fetchInvoiceById = async (invoiceId, config = {}) => {
  const { data } = await apiClient.get(`/billing/${invoiceId}`, config);
  return data.data;
};

export const updateInvoiceStatus = async (invoiceId, statusUpdate, config = {}) => {
  const { data } = await apiClient.patch(`/billing/${invoiceId}/status`, statusUpdate, config);
  return data.data;
};
