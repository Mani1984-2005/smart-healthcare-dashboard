// src/api/pharmacyOcr.js
//
// Pharmacy Prescription OCR & Medicine Intelligence API client.
// Extends the existing `/api/prescription-uploads` surface with:
//  - Real XHR upload progress reporting (browser-managed multipart boundary)
//  - Formulary medicine catalogue search for manual pharmacist selection
//  - Re-running multi-attribute catalogue matching after pharmacist edits
//
// Never fabricates Authorization headers, never sets Content-Type manually on
// FormData, and never creates clinical prescription or dispensing records directly.

import { apiClient } from './client.js';
import {
  OCR_UPLOAD_SOURCES,
  OCR_MAX_FILE_SIZE_MB,
  ALLOWED_FILE_TYPES,
  validateUploadFile,
  deriveUploadSource,
  fetchPrescriptionUploads,
  fetchPrescriptionUpload,
  fetchPrescriptionUploadAudit,
  submitPrescriptionUploadReview,
  deletePrescriptionUpload,
  prescriptionDocumentUrl,
} from './prescriptionUploads.js';

export {
  OCR_UPLOAD_SOURCES,
  OCR_MAX_FILE_SIZE_MB,
  ALLOWED_FILE_TYPES,
  validateUploadFile,
  deriveUploadSource,
  fetchPrescriptionUploads,
  fetchPrescriptionUpload,
  fetchPrescriptionUploadAudit,
  submitPrescriptionUploadReview,
  deletePrescriptionUpload,
  prescriptionDocumentUrl,
};

/**
 * Uploads a prescription image or PDF to POST /api/prescription-uploads using
 * XMLHttpRequest so genuine byte-level upload progress can be displayed.
 * Preserves browser-managed multipart Content-Type and same-origin credentials.
 */
export function uploadPrescriptionWithProgress(
  file,
  { uploadSource, onProgress } = {}
) {
  const source = uploadSource || deriveUploadSource(file);
  const check = validateUploadFile(file, { uploadSource: source });
  if (!check.ok) {
    return Promise.reject(new Error(check.error));
  }

  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('prescription', file);
    formData.append('uploadSource', source);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/prescription-uploads', true);
    xhr.withCredentials = true;

    if (typeof onProgress === 'function' && xhr.upload) {
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
          onProgress({ loaded: evt.loaded, total: evt.total, percentage: pct, stage: 'uploading' });
        }
      };
      xhr.upload.onload = () => {
        onProgress({ loaded: file.size, total: file.size, percentage: 100, stage: 'processing' });
      };
    }

    xhr.onload = () => {
      let body = null;
      try {
        body = JSON.parse(xhr.responseText || '{}');
      } catch {
        body = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && body?.success !== false) {
        resolve(body?.data ?? body);
        return;
      }

      const message =
        body?.error?.message ||
        body?.message ||
        `Upload failed with status ${xhr.status}`;
      const err = new Error(message);
      err.status = xhr.status;
      err.code = body?.error?.code || null;
      err.details = body?.error?.details || null;
      reject(err);
    };

    xhr.onerror = () => {
      const err = new Error('Network error while uploading prescription document.');
      err.status = 0;
      reject(err);
    };

    xhr.send(formData);
  });
}

/**
 * Queries the backend formulary catalogue for manual pharmacist selection.
 */
export async function searchMedicineCatalogueApi({
  q = '',
  category = '',
  dosageForm = '',
  limit = 30,
} = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  if (category && category.trim()) params.set('category', category.trim());
  if (dosageForm && dosageForm.trim()) params.set('dosageForm', dosageForm.trim());
  if (limit) params.set('limit', String(limit));

  const qs = params.toString();
  const res = await apiClient.get(
    `/prescription-uploads/catalogue${qs ? `?${qs}` : ''}`
  );
  return res?.data?.data ?? [];
}

/**
 * Re-runs server-side Medicine Intelligence matching after pharmacist edits.
 */
export async function rematchPrescriptionMedicines(uploadId, { medicines = [], extraCatalogue = [] } = {}) {
  const res = await apiClient.post(
    `/prescription-uploads/${encodeURIComponent(uploadId)}/match`,
    { medicines, extraCatalogue }
  );
  return res?.data?.data ?? null;
}
