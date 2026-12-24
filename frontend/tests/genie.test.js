import assert from 'node:assert/strict';
import { createHttpClient } from '../src/services/httpClient.js';
import { createAiApi } from '../src/services/aiApi.js';
import { genieErrorMessage } from '../src/utils/genieErrors.js';

const originalFetch = globalThis.fetch;
const calls = [];
const api = createAiApi(async (path, options) => { calls.push({ url: `/ai${path}`, options }); return { conversation_id: 'c1', assistant_message: 'Ready', status: 'ready' }; });
try {
  await api.createConversation('Find dinner', 'jwt');
  await api.sendMessage('c1', 'make it two', 'jwt');
  await api.getConversation('c1', 'jwt');
  await api.approve('c1', 'opaque-confirmation-id-12345678901234567890', 'approve', 'high_value', 'jwt');
  await api.confirmCancellation('c1', '0123456789abcdef01234567', 'reject', 'jwt');
  await api.reset('c1', 'jwt');
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method || 'GET']), [
    ['/ai/api/conversations', 'POST'], ['/ai/api/conversations/c1/messages', 'POST'],
    ['/ai/api/conversations/c1', 'GET'], ['/ai/api/conversations/c1/approval', 'POST'],
    ['/ai/api/conversations/c1/cancellation', 'POST'], ['/ai/api/conversations/c1', 'DELETE'],
  ]);
  assert.deepEqual(calls[3].options.body, { pending_preview_id: 'opaque-confirmation-id-12345678901234567890', decision: 'approve', stage: 'high_value' });
  assert.deepEqual(calls[4].options.body, { order_id: '0123456789abcdef01234567', decision: 'reject' });
  assert.equal(calls.every(({ options }) => options.token === 'jwt'), true);
} finally { globalThis.fetch = originalFetch; }

const request = createHttpClient('/ai');
globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'LLM_RATE_LIMITED', message: 'Try later' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
try { await assert.rejects(() => request('/api/conversations', { method: 'POST', body: { message: 'Hi' }, token: 'jwt' }), (error) => error.status === 429 && error.code === 'LLM_RATE_LIMITED'); }
finally { globalThis.fetch = originalFetch; }

assert.match(genieErrorMessage({ status: 413, code: 'LLM_INPUT_BUDGET_EXCEEDED' }), /too much context/);
assert.match(genieErrorMessage({ status: 429, code: 'LLM_RATE_LIMITED' }), /rate limited/);
assert.match(genieErrorMessage({ status: 504, code: 'LLM_TIMEOUT' }), /too long to respond/);
assert.match(genieErrorMessage({ status: 502, code: 'LLM_INVALID_REQUEST_OR_MODEL' }), /configured AI service/);
assert.match(genieErrorMessage({ status: 503, code: 'LLM_UNAVAILABLE' }), /could not reach its AI service/);

console.log('Genie authenticated conversation API checks passed.');
