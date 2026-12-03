// backend/src/utils/dataExport.js
// Reusable, safe CSV and JSON offline backup serialization utilities.

import { AppError } from './AppError.js';

export const ALLOWED_EXPORT_FORMATS = ['csv', 'json'];
export const MAX_EXPORT_RECORDS = 5000;

export function resolveExportFormat(rawFormat = 'csv') {
  const normalized = String(rawFormat || 'csv').trim().toLowerCase();
  if (!ALLOWED_EXPORT_FORMATS.includes(normalized)) {
    throw AppError.badRequest(
      `Invalid export format "${rawFormat}". Allowed formats: ${ALLOWED_EXPORT_FORMATS.join(', ')}.`
    );
  }
  return normalized;
}

/**
 * Formats and escapes a single CSV cell per RFC 4180 while neutralizing
 * leading spreadsheet formula triggers (=, +, -, @, tab, CR).
 */
export function sanitizeCsvCell(value) {
  let text;
  if (value === null || value === undefined) {
    text = '';
  } else if (value instanceof Date) {
    text = value.toISOString();
  } else if (Array.isArray(value)) {
    text = value
      .map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item)))
      .join('; ');
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }

  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/**
 * Serializes an array of plain records into RFC 4180 CSV using explicit column
 * definitions so internal fields are never accidentally exported.
 */
export function toCsv(records = [], columns = []) {
  const headerLine = columns.map((col) => sanitizeCsvCell(col.header)).join(',');
  const dataLines = records.map((record) =>
    columns
      .map((col) => {
        const raw = typeof col.value === 'function' ? col.value(record) : record?.[col.key];
        return sanitizeCsvCell(raw);
      })
      .join(',')
  );
  return [headerLine, ...dataLines].join('\r\n');
}

/**
 * Wraps exported records in a versioned, structured JSON backup envelope.
 */
export function toJsonBackup({
  resource,
  records = [],
  filters = {},
  disclaimer = undefined,
}) {
  const envelope = {
    schemaVersion: '1.0',
    exportedAt: new Date().toISOString(),
    resource,
    recordCount: records.length,
    filters,
    ...(disclaimer ? { disclaimer } : {}),
    records,
  };
  return JSON.stringify(envelope, null, 2);
}

export function buildExportFilename(prefix, format) {
  const safePrefix = String(prefix || 'medicare-backup')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  const dateStamp = new Date().toISOString().split('T')[0];
  return `${safePrefix}-${dateStamp}.${format}`;
}

export function sendExportResponse(res, { prefix, format, payload }) {
  const filename = buildExportFilename(prefix, format);
  const contentType =
    format === 'json'
      ? 'application/json; charset=utf-8'
      : 'text/csv; charset=utf-8';

  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(payload);
}
