import { createHttpClient } from './httpClient.js';
import { setSessionExpiredHandler } from './commerceApi.js';

const baseUrl = import.meta.env?.VITE_AI_API_BASE_URL || '/ai';
export const STREAM_REQUEST_TIMEOUT_MS = 8 * 60 * 1000;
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

export function buildStreamRequestPayload(message, requestId, personalizationEnabled = true) {
  const payload = { message, request_id: requestId };
  // Omit the current default so a pre-G2 strict AI service can still accept the stream request.
  if (personalizationEnabled === false) payload.personalization_enabled = false;
  return payload;
}

export async function streamConversation({ conversationId, message, token, requestId = crypto.randomUUID(), personalizationEnabled = true, responseLanguage = 'en-IN', onEvent, timeoutMs = STREAM_REQUEST_TIMEOUT_MS }) {
  const path = conversationId
    ? `/api/conversations/${encodeURIComponent(conversationId)}/messages/stream`
    : '/api/conversations/stream';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST', signal: controller.signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-Genie-Response-Language': responseLanguage },
    body: JSON.stringify(buildStreamRequestPayload(message, requestId, personalizationEnabled)),
  });
  if (!response.ok) {
    let payload = {};
    try { payload = await response.json(); } catch { /* retain a bounded generic error */ }
    const error = new Error(payload.error?.message || 'Genie stream could not start.');
    error.code = payload.error?.code || 'STREAM_REQUEST_FAILED';
    error.status = response.status;
    error.response = payload;
    throw error;
  }
  if (!response.body) throw new Error('Streaming is not available in this browser.');
  reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;
  let finalReceived = false;
  let terminalError = null;
  const dispatch = (block) => {
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    let parsed;
    try { parsed = JSON.parse(data.join('\n')); } catch { return; }
    onEvent?.(event, parsed);
    if (event === 'final_response') { result = parsed.result; finalReceived = true; }
    if (event === 'error') {
      terminalError = new Error(parsed.message || 'Genie could not complete this request safely.');
      terminalError.code = parsed.code;
      terminalError.streamError = true;
    }
  };
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || '';
    blocks.forEach(dispatch);
    if (finalReceived) {
      await reader.cancel();
      return result;
    }
    if (done) {
      if (buffer.trim()) dispatch(buffer);
      break;
    }
  }
  if (!result && terminalError) throw terminalError;
  if (!result) throw new Error('Genie stream ended before a final response. Reconnect with the same request ID to retrieve the result.');
  return result;
  } catch (error) {
    if (controller.signal.aborted) {
      const timeout = new Error('Genie took too long to finish. Check the current cart before retrying.');
      timeout.code = 'STREAM_TIMEOUT';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    reader?.releaseLock();
  }
}

export const aiApi = createAiApi(request);
