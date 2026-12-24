import { createHttpClient } from './httpClient.js';
import { setSessionExpiredHandler } from './commerceApi.js';

const baseUrl = import.meta.env?.VITE_AI_API_BASE_URL || '/ai';
const rawRequest = createHttpClient(baseUrl);
const request = async (...args) => {
  try { return await rawRequest(...args); }
  catch (error) {
    if (error.status === 401 && args[1]?.token) setSessionExpiredHandler(error);
    throw error;
  }
};

export function createAiApi(apiRequest) {
  return {
    request: apiRequest,
    createConversation: (message, token) => apiRequest('/api/conversations', { method: 'POST', body: { message }, token }),
    getConversation: (id, token) => apiRequest(`/api/conversations/${encodeURIComponent(id)}`, { token }),
    sendMessage: (id, message, token) => apiRequest(`/api/conversations/${encodeURIComponent(id)}/messages`, { method: 'POST', body: { message }, token }),
    approve: (id, pendingPreviewId, decision, stage, token) => apiRequest(`/api/conversations/${encodeURIComponent(id)}/approval`, { method: 'POST', body: { pending_preview_id: pendingPreviewId, decision, stage }, token }),
    confirmCancellation: (id, orderId, decision, token) => apiRequest(`/api/conversations/${encodeURIComponent(id)}/cancellation`, { method: 'POST', body: { order_id: orderId, decision }, token }),
    reset: (id, token) => apiRequest(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE', token }),
  };
}

export const aiApi = createAiApi(request);
