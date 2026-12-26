import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { createHttpClient } from '../src/services/httpClient.js';
import { buildStreamRequestPayload, createAiApi, streamConversation, STREAM_REQUEST_TIMEOUT_MS } from '../src/services/aiApi.js';
import { detectGenieResponseLanguage, genieErrorMessage } from '../src/utils/genieErrors.js';
import { isPersonalizationEnabled, setPersonalizationEnabled } from '../src/utils/personalization.js';
import { createConversationEventGate, createNewChatUiState } from '../src/utils/genieConversation.js';
import { claimAutoReadResponse, createSpeechRecognition, isSpeechRecognitionSupported, isSpeechSynthesisSupported, speechRecognitionErrorMessage, startSpeechOutput } from '../src/utils/voice.js';

const originalFetch = globalThis.fetch;
assert.equal(isSpeechRecognitionSupported({}), false);
assert.equal(isSpeechSynthesisSupported({}), false);
assert.equal(createSpeechRecognition({}, { language: 'en-IN' }), null);
assert.match(speechRecognitionErrorMessage('not-allowed'), /Microphone access was denied/);
let transcript = '';
let recognitionError = '';
let recordingStopped = false;
class FakeRecognition { stop() { recordingStopped = true; } }
const recognition = createSpeechRecognition({ SpeechRecognition: FakeRecognition }, {
  language: 'hi-IN', onTranscript: (value) => { transcript = value; }, onError: (value) => { recognitionError = value; },
});
assert.equal(recognition.lang, 'hi-IN');
assert.equal(recognition.continuous, false);
recognition.onresult({ results: [{ isFinal: true, 0: { transcript: 'Mera favourite khana' } }] });
recognition.onresult({ results: [{ isFinal: true, 0: { transcript: 'Mera favourite khana' } }], resultIndex: 0 });
recognition.onerror({ error: 'not-allowed' });
recognition.stop();
assert.equal(transcript, 'Mera favourite khana');
assert.match(recognitionError, /browser settings/);
assert.equal(recordingStopped, true);
let ignoredTranscript = '';
const staleRecognition = createSpeechRecognition({ SpeechRecognition: class {} }, {
  language: 'en-IN', isCurrent: () => false, onTranscript: (value) => { ignoredTranscript = value; },
});
assert.equal(staleRecognition.lang, 'en-IN');
staleRecognition.onresult({ results: [{ isFinal: true, 0: { transcript: 'stale result' } }] });
assert.equal(ignoredTranscript, '', 'late results from a stopped recognition instance are ignored');
let spoken;
let cancelled = 0;
class FakeUtterance { constructor(text) { this.text = text; } }
const speechScope = { SpeechSynthesisUtterance: FakeUtterance, speechSynthesis: { cancel() { cancelled += 1; }, speak(value) { spoken = value; } } };
assert.equal(isSpeechSynthesisSupported(speechScope), true);
const speech = startSpeechOutput('Hello', { scope: speechScope, language: 'hi-IN' });
assert.equal(spoken.text, 'Hello');
assert.equal(spoken.lang, 'hi-IN');
speech.stop();
assert.equal(cancelled, 2);
const hindiVoice = { lang: 'hi-IN', name: 'Hindi voice' };
const voiceScope = { SpeechSynthesisUtterance: FakeUtterance, speechSynthesis: {
  getVoices: () => [hindiVoice], cancel() {}, speak(value) { spoken = value; },
} };
startSpeechOutput('नमस्ते', { scope: voiceScope, language: 'hi-IN' });
assert.equal(spoken.voice, hindiVoice, 'select a matching browser Hindi voice when available');
startSpeechOutput('आपके लिए विकल्प मिले।', { scope: voiceScope, language: 'en-IN' });
assert.equal(spoken.lang, 'hi-IN', 'Hindi response text selects Hindi speech even when the UI language was English');
assert.equal(spoken.voice, hindiVoice);
let playbackError = '';
startSpeechOutput('Hello', { scope: { ...speechScope, speechSynthesis: { cancel() {}, speak() {}, getVoices: () => [] } },
  onError: (message) => { playbackError = message; } });
assert.equal(playbackError, '', 'missing matching voices falls back to the browser default');
const readClaims = new Set();
const voiceRead = { requestId: 'voice-request', conversationId: 'conversation-1', voiceOriginated: true,
  enabled: true, muted: false, response: 'Ready', seenRequestIds: readClaims };
assert.equal(claimAutoReadResponse(voiceRead), true);
assert.equal(claimAutoReadResponse(voiceRead), false, 'SSE replay cannot trigger a second automatic playback');
assert.equal(claimAutoReadResponse({ ...voiceRead, requestId: 'typed-request', voiceOriginated: false }), false,
  'typed submissions are never auto-read');
assert.equal(claimAutoReadResponse({ ...voiceRead, requestId: 'muted-request', muted: true }), false);

assert.equal(createNewChatUiState({ busy: true }), null, 'New Chat reset is blocked during an active request');
assert.equal(createNewChatUiState({ pending: { confirmation_id: 'preview' } }), null,
  'New Chat reset is blocked while order approval is pending');
assert.equal(createNewChatUiState({ pendingCancellation: { order_id: 'order' } }), null,
  'New Chat reset is blocked while cancellation approval is pending');
const newChatState = createNewChatUiState({});
assert.deepEqual(newChatState, {
  conversationId: null, messages: [], catalog: {}, catalogDetails: [], pending: null,
  pendingCancellation: null, draft: '', error: '', activity: [], voiceError: '',
  recording: false, voiceDraft: false,
}, 'successful New Chat clears conversation-scoped UI state');
assert.equal(Object.hasOwn(newChatState, 'cart'), false, 'New Chat leaves the authenticated cart untouched');
assert.equal(Object.hasOwn(newChatState, 'voiceLanguage'), false, 'New Chat preserves saved voice preferences');

const eventGate = createConversationEventGate();
const oldGeneration = eventGate.begin('old-request');
assert.equal(eventGate.accepts(oldGeneration, 'old-request'), true);
assert.equal(eventGate.complete(oldGeneration, 'old-request'), true);
assert.equal(eventGate.accepts(oldGeneration, 'old-request'), false, 'terminal completion clears ownership after releasing the UI');
const failedGeneration = eventGate.begin('failed-request');
assert.equal(eventGate.complete(failedGeneration + 1, 'failed-request'), false, 'stale requests cannot release a newer request state');
assert.equal(eventGate.accepts(failedGeneration, 'failed-request'), true, 'a stale completion cannot clear the current request gate');
eventGate.reset();
const newGeneration = eventGate.begin('new-request');
assert.equal(eventGate.accepts(oldGeneration, 'old-request'), false,
  'late SSE events from a pre-reset request cannot update the new activity list');
assert.equal(eventGate.accepts(newGeneration, 'new-request'), true);
assert.deepEqual(buildStreamRequestPayload('typed text', '00112233-4455-6677-8899-aabbccddeeff'), {
  message: 'typed text', request_id: '00112233-4455-6677-8899-aabbccddeeff',
}, 'enabled-by-default requests omit the additive G2 flag for older strict AI services');
assert.deepEqual(buildStreamRequestPayload('typed text', '00112233-4455-6677-8899-aabbccddeeff', false), {
  message: 'typed text', request_id: '00112233-4455-6677-8899-aabbccddeeff', personalization_enabled: false,
});
for (const text of ['Suggest something I usually like.', 'Mujhe ek veg dosa chahiye.', 'मुझे शाकाहारी डोसा चाहिए।']) {
  for (const origin of ['typed', 'voice']) {
    let submittedText = text;
    if (origin === 'voice') {
      const recognitionForDraft = createSpeechRecognition({ SpeechRecognition: class {} }, {
        language: text.startsWith('मुझे') ? 'hi-IN' : 'en-IN',
        onTranscript: (value) => { submittedText = value; },
      });
      recognitionForDraft.onresult({ results: [{ isFinal: true, 0: { transcript: text } }] });
    }
    const payload = buildStreamRequestPayload(submittedText, '00112233-4455-6677-8899-aabbccddeeff');
    assert.deepEqual(payload, { message: text, request_id: '00112233-4455-6677-8899-aabbccddeeff' }, `${origin} draft uses the same valid SSE payload`);
  }
}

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
assert.match(genieErrorMessage({ code: 'STREAM_TIMEOUT' }), /duplicate actions/);
assert.equal(STREAM_REQUEST_TIMEOUT_MS, 480_000, 'client deadline covers bounded normal graph iterations and tool calls');
assert.equal(detectGenieResponseLanguage('मुझे खाना चाहिए'), 'hi-IN');
assert.equal(detectGenieResponseLanguage('Mujhe dinner suggest karo'), 'hinglish');
assert.equal(detectGenieResponseLanguage('Find dinner', 'hi-IN'), 'en-IN', 'speech recognition language does not dictate response language');
assert.equal(detectGenieResponseLanguage('मुझे खाना चाहिए', 'en-IN', 'en-IN'), 'hi-IN', 'Hindi message switches response to Hindi');
assert.equal(detectGenieResponseLanguage('I want dinner', 'hi-IN', 'hi-IN'), 'en-IN', 'English message switches response back to English');
assert.equal(detectGenieResponseLanguage('Mujhe dessert suggest karo', 'en-IN', 'en-IN'), 'hinglish');
assert.equal(detectGenieResponseLanguage('Add one', 'en-IN', 'hi-IN'), 'hi-IN', 'short ambiguous replies inherit conversation language');
assert.equal(detectGenieResponseLanguage('English mein jawab do', 'hi-IN', 'hi-IN'), 'en-IN', 'explicit language request wins over message script');
assert.match(genieErrorMessage({ code: 'LLM_RATE_LIMITED' }, 'hi-IN'), /Genie पर/);
assert.match(genieErrorMessage({ code: 'LLM_TIMEOUT' }, 'hinglish'), /Genie ko respond/);

const streamedEvents = [];
globalThis.fetch = async (url, options) => {
  assert.equal(url, '/ai/api/conversations/c1/messages/stream');
  assert.equal(options.headers.Authorization, 'Bearer jwt');
  assert.equal(options.headers['X-Genie-Response-Language'], 'en-IN');
  assert.equal(JSON.parse(options.body).request_id, 'd0ea4f5e-a7c2-4b1b-bc63-75667b252b0c');
  assert.equal(JSON.parse(options.body).personalization_enabled, false);
  return new Response([
    'event: request_started\ndata: {}\n\n',
    'event: tool_started\ndata: {"event_id":"tool-1","label":"Searching restaurants"}\n\n',
    'event: tool_completed\ndata: {"event_id":"tool-1","duration_ms":18,"success":true}\n\n',
    'event: final_response\ndata: {"result":{"conversation_id":"c1","assistant_message":"Ready"}}\n\n',
    'event: done\ndata: {}\n\n',
  ].join(''), { headers: { 'Content-Type': 'text/event-stream' } });
};
try {
  const streamed = await streamConversation({ conversationId: 'c1', message: 'Find dinner', token: 'jwt',
    requestId: 'd0ea4f5e-a7c2-4b1b-bc63-75667b252b0c', personalizationEnabled: false, responseLanguage: 'en-IN',
    onEvent: (name, data) => streamedEvents.push([name, data]) });
  assert.equal(streamed.assistant_message, 'Ready');
  assert.deepEqual(streamedEvents.map(([name]) => name), ['request_started', 'tool_started', 'tool_completed', 'final_response', 'done']);
  assert.equal(streamedEvents[2][1].duration_ms, 18);
} finally { globalThis.fetch = originalFetch; }

globalThis.fetch = async (_url, options) => new Promise((_resolve, reject) => {
  options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
});
try {
  await assert.rejects(() => streamConversation({ message: 'Find dinner', token: 'jwt', requestId: crypto.randomUUID(), timeoutMs: 5 }),
    (error) => error.code === 'STREAM_TIMEOUT', 'a stalled SSE stream times out so request controls can release');
} finally { globalThis.fetch = originalFetch; }

globalThis.fetch = async () => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode('event: final_response\ndata: {"result":{"assistant_message":"Done"}}\n\n')); },
}), { headers: { 'Content-Type': 'text/event-stream' } });
try {
  const terminal = await streamConversation({ message: 'Find dinner', token: 'jwt', requestId: crypto.randomUUID(), timeoutMs: 25 });
  assert.equal(terminal.assistant_message, 'Done', 'the final SSE event releases the request without waiting for connection close');
} finally { globalThis.fetch = originalFetch; }

const requestBodies = [];
const requestLanguages = [];
globalThis.fetch = async (_url, options) => {
  requestBodies.push(JSON.parse(options.body));
  requestLanguages.push(options.headers['X-Genie-Response-Language']);
  return new Response('event: final_response\ndata: {"result":{"conversation_id":"new","assistant_message":"Ready"}}\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  });
};
try {
  for (const text of ['Suggest something I usually like.', 'Mujhe ek veg dosa chahiye.', 'मुझे शाकाहारी डोसा चाहिए।']) {
    for (const origin of ['typed', 'voice']) {
      let submittedText = text;
      if (origin === 'voice') {
        const recognitionForDraft = createSpeechRecognition({ SpeechRecognition: class {} }, {
          language: text.startsWith('मुझे') ? 'hi-IN' : 'en-IN',
          onTranscript: (value) => { submittedText = value; },
        });
        recognitionForDraft.onresult({ results: [{ isFinal: true, 0: { transcript: text } }] });
      }
      const responseLanguage = text.startsWith('à¤®') ? 'hi-IN' : 'en-IN';
      await streamConversation({ message: submittedText, token: 'jwt', requestId: crypto.randomUUID(), responseLanguage,
        onEvent: () => {} });
      assert.equal(requestBodies.at(-1).message, text, `${origin} submission sends the exact draft text`);
      assert.equal(requestBodies.at(-1).personalization_enabled, undefined,
        'default preference behavior is supplied by the backend schema');
      assert.equal(requestLanguages.at(-1), responseLanguage);
    }
  }
} finally { globalThis.fetch = originalFetch; }

globalThis.fetch = async () => new Response('event: error\ndata: {"code":"LLM_TIMEOUT","message":"Genie could not complete this request safely."}\n\n', {
  headers: { 'Content-Type': 'text/event-stream' },
});
try {
  await assert.rejects(() => streamConversation({ message: 'Find dinner', token: 'jwt',
    requestId: crypto.randomUUID(), onEvent() {} }), (error) => error.code === 'LLM_TIMEOUT' && error.streamError === true);
  assert.match(genieErrorMessage({ code: 'LLM_OUTPUT_TRUNCATED' }), /Check your current cart/);
} finally { globalThis.fetch = originalFetch; }

const originalStorage = globalThis.localStorage;
const memoryStorage = new Map();
globalThis.localStorage = { getItem: (key) => memoryStorage.get(key) ?? null, setItem: (key, value) => memoryStorage.set(key, value) };
try {
  assert.equal(isPersonalizationEnabled('alice'), true);
  setPersonalizationEnabled('alice', false);
  assert.equal(isPersonalizationEnabled('alice'), false);
  assert.equal(isPersonalizationEnabled('bob'), true, 'preference is scoped to the signed-in user');
} finally {
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
}

const vite = await createServer({ configFile: fileURLToPath(new URL('../vite.config.js', import.meta.url)), server: { middlewareMode: true }, appType: 'custom' });
try {
  const { LiveActivity, Message, OrderHistoryList, completeActiveActivities } = await vite.ssrLoadModule('/src/pages/GeniePage.jsx');
  assert.equal(renderToStaticMarkup(React.createElement(LiveActivity, { busy: true, items: [] })), '',
    'Live Activity stays hidden until an event exists');
  const markup = renderToStaticMarkup(React.createElement(LiveActivity, { busy: false, items: [
    { id: 'tool-1', label: 'Searching restaurants', status: 'success', duration_ms: 18 },
    { id: 'tool-2', label: 'Checking menu', status: 'failed', duration_ms: 9 },
  ] }));
  assert.match(markup, /Live activity/);
  assert.match(markup, /Searching restaurants/);
  assert.match(markup, /0\.0s/);
  assert.match(markup, /Failed/);
  const ended = completeActiveActivities([
    { id: 'model-a', status: 'active', startedAt: 100 },
    { id: 'model-b', status: 'active', startedAt: 325 },
  ], { result: { status: 'ready' } }, 900);
  assert.deepEqual(ended.map((item) => item.duration_ms), [800, 575], 'open activity rows retain their own measured elapsed durations');
  const responseMarkup = renderToStaticMarkup(React.createElement(Message, {
    message: { role: 'assistant', content: 'Your menu is ready.' }, messageId: 'assistant-1',
    speechSupported: true, speaking: false, onReadAloud() {},
  }));
  assert.match(responseMarkup, /Read aloud/);
  const unsupportedMarkup = renderToStaticMarkup(React.createElement(Message, {
    message: { role: 'assistant', content: 'Your menu is ready.' }, messageId: 'assistant-1', speechSupported: false,
  }));
  assert.match(unsupportedMarkup, /disabled/);
  const mutedMarkup = renderToStaticMarkup(React.createElement(Message, {
    message: { role: 'assistant', content: 'Muted response.' }, messageId: 'assistant-muted',
    speechSupported: true, speechMuted: true,
  }));
  assert.match(mutedMarkup, /disabled/);
  const historyMarkup = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(OrderHistoryList, { language: 'hi-IN', orders: [{
      order_id: '0123456789abcdef01234567', restaurant: { name: 'Masala Kitchen' },
      items: [{ name: 'Jeera Rice', quantity: 1 }], total: 286, status: 'CANCELLED',
      placed_at: '2026-12-24T09:30:00+00:00', eta_minutes: null, estimated_delivery_at: null,
    }] })));
  assert.match(historyMarkup, /CANCELLED/);
  assert.match(historyMarkup, /Jeera Rice/);
  assert.match(historyMarkup, /286/);
  assert.match(historyMarkup, /ट्रैक करें/);
  assert.match(historyMarkup, /\/orders\/0123456789abcdef01234567/);
} finally { await vite.close(); }

console.log('Genie authenticated conversation API checks passed.');
