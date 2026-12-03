// src/api/client.js
// Fetch-based apiClient with consistent error handling, AbortSignal forwarding,
// optional in-memory Bearer token propagation (never persisted to Web Storage),
// and support for GET, POST, PUT, PATCH, DELETE.

let inMemoryAccessToken = null;

export function setAccessToken(token) {
  inMemoryAccessToken = typeof token === 'string' && token.trim() ? token.trim() : null;
}

export function getAccessToken() {
  return inMemoryAccessToken;
}

function getApiBase() {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
      ? String(import.meta.env.VITE_API_BASE_URL).trim().replace(/\/+$/, '')
      : '';
  return configured || '/api';
}

function buildHeaders(extraHeaders = {}, { isJson = false } = {}) {
  const headers = {
    Accept: 'application/json',
    ...(isJson ? { 'Content-Type': 'application/json' } : {}),
    ...(extraHeaders || {}),
  };
  if (inMemoryAccessToken && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${inMemoryAccessToken}`;
  }
  return headers;
}

async function parseResponse(res) {
  const contentType = res.headers.get('content-type') || '';
  let data = null;

  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    const text = await res.text().catch(() => '');
    if (text) {
      data = { message: text.length > 250 ? `${text.slice(0, 250)}...` : text };
    }
  }

  if (!res.ok) {
    const message =
      data?.error?.message ||
      data?.message ||
      (typeof data?.error === 'string' ? data.error : null) ||
      `HTTP ${res.status}: ${res.statusText || 'Request failed'}`;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    if (data?.error?.code) {
      err.code = data.error.code;
    }
    throw err;
  }

  return { data: data ?? {} };
}

export const apiClient = {
  get: async (endpoint, config = {}) => {
    let url = `${getApiBase()}${endpoint}`;
    if (config.params) {
      const q = new URLSearchParams(config.params).toString();
      if (q) {
        url += (url.includes('?') ? '&' : '?') + q;
      }
    }
    const res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(config.headers),
      ...(config.signal ? { signal: config.signal } : {}),
    });
    return parseResponse(res);
  },

  post: async (endpoint, body, config = {}) => {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${getApiBase()}${endpoint}`, {
      method: 'POST',
      body: isFormData ? body : JSON.stringify(body),
      headers: buildHeaders(config.headers, { isJson: !isFormData }),
      ...(config.signal ? { signal: config.signal } : {}),
    });
    return parseResponse(res);
  },

  put: async (endpoint, body, config = {}) => {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${getApiBase()}${endpoint}`, {
      method: 'PUT',
      body: isFormData ? body : JSON.stringify(body),
      headers: buildHeaders(config.headers, { isJson: !isFormData }),
      ...(config.signal ? { signal: config.signal } : {}),
    });
    return parseResponse(res);
  },

  patch: async (endpoint, body, config = {}) => {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${getApiBase()}${endpoint}`, {
      method: 'PATCH',
      body: isFormData ? body : JSON.stringify(body),
      headers: buildHeaders(config.headers, { isJson: !isFormData }),
      ...(config.signal ? { signal: config.signal } : {}),
    });
    return parseResponse(res);
  },

  delete: async (endpoint, config = {}) => {
    const res = await fetch(`${getApiBase()}${endpoint}`, {
      method: 'DELETE',
      headers: buildHeaders(config.headers),
      ...(config.signal ? { signal: config.signal } : {}),
    });
    return parseResponse(res);
  },
};
