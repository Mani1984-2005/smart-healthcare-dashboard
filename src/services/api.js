// Legacy helper retained for backward compatibility.
// New code should import `apiClient` from `src/api/client.js`, which uses the
// canonical `/api` base path and in-memory Bearer token propagation.
import { apiClient } from '../api/client.js';

const request = async (method, endpoint, options = {}) => {
  switch (method) {
    case 'GET':
      return apiClient.get(endpoint, options);
    case 'POST':
      return apiClient.post(endpoint, options.body, options);
    case 'PUT':
      return apiClient.put(endpoint, options.body, options);
    case 'PATCH':
      return apiClient.patch(endpoint, options.body, options);
    case 'DELETE':
      return apiClient.delete(endpoint, options);
    default:
      throw new Error(`Unsupported HTTP method: ${method}`);
  }
};

const api = {
  get: (endpoint, params, options = {}) =>
    request('GET', endpoint, { ...options, params }),
  post: (endpoint, body, options = {}) =>
    request('POST', endpoint, { ...options, body }),
  put: (endpoint, body, options = {}) =>
    request('PUT', endpoint, { ...options, body }),
  patch: (endpoint, body, options = {}) =>
    request('PATCH', endpoint, { ...options, body }),
  delete: (endpoint, options = {}) =>
    request('DELETE', endpoint, options),
};

export default api;
export const apiGet = api.get;
export const apiPost = api.post;
export const apiPut = api.put;
export const apiPatch = api.patch;
export const apiDelete = api.delete;
