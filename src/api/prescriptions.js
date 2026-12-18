import { apiClient } from './client.js';

export async function uploadPrescription(file, uploadSource) {
  const formData = new FormData();
  formData.append('prescription', file);
  formData.append('uploadSource', uploadSource);

  // Multipart Content-Type (including boundary) is set by the browser/fetch.
  const { data } = await apiClient.post('/prescriptions/upload', formData);
  return data.data;
}

export async function fetchPrescriptions(page = 1, limit = 20) {
  const { data } = await apiClient.get('/prescriptions', { params: { page, limit } });
  return data;
}

export async function fetchPrescription(id) {
  const { data } = await apiClient.get(`/prescriptions/${id}`);
  return data.data;
}

export async function fetchPrescriptionAuditTrail(id) {
  const { data } = await apiClient.get(`/prescriptions/${id}/audit`);
  return data.data;
}

export async function deletePrescription(id) {
  const { data } = await apiClient.delete(`/prescriptions/${id}`);
  return data.data;
}
