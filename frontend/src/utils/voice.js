export function getSpeechRecognitionConstructor(scope = globalThis) {
  return scope?.SpeechRecognition || scope?.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(scope = globalThis) {
  return Boolean(getSpeechRecognitionConstructor(scope));
}

export function createSpeechRecognition(scope, { language, onTranscript, onError, onStart, onEnd, onNoResult, isCurrent = () => true }) {
  const Recognition = getSpeechRecognitionConstructor(scope);
  if (!Recognition) return null;
  const recognition = new Recognition();
  recognition.lang = language === 'hi-IN' ? 'hi-IN' : 'en-IN';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  const finalResults = new Map();
  let hadError = false;
  recognition.onstart = () => { if (isCurrent()) onStart?.(); };
  recognition.onend = () => { if (isCurrent()) { if (finalResults.size === 0 && !hadError) onNoResult?.(); onEnd?.(); } };
  recognition.onerror = (event) => { if (isCurrent()) { hadError = true; onError?.(speechRecognitionErrorMessage(event?.error)); } };
  recognition.onresult = (event) => {
    if (!isCurrent()) return;
    const results = event?.results || [];
    const beginAt = Math.max(0, Number(event?.resultIndex) || 0);
    const additions = [];
    for (let index = beginAt; index < results.length; index += 1) {
      const result = results[index];
      if (result?.isFinal && result?.[0]?.transcript && !finalResults.has(index)) {
        const value = result[0].transcript.trim();
        finalResults.set(index, value);
        if (value) additions.push(value);
      }
    }
    const transcript = additions.join(' ').trim();
    if (transcript) onTranscript?.(transcript);
  };
  return recognition;
}

export function speechRecognitionErrorMessage(code) {
  const messages = {
    'not-allowed': 'Microphone access was denied. Allow microphone access in your browser settings or type your message.',
    'service-not-allowed': 'Speech recognition is blocked by the browser. You can type your message instead.',
    'audio-capture': 'No microphone was found. Connect a microphone or type your message.',
    'no-speech': 'No speech was detected. Try again or type your message.',
    network: 'Browser speech recognition is unavailable right now. You can type your message.',
    aborted: 'Recording stopped.',
  };
  return messages[code] || 'Speech recognition could not start. You can type your message.';
}

export function isSpeechSynthesisSupported(scope = globalThis) {
  return Boolean(scope?.speechSynthesis && scope?.SpeechSynthesisUtterance);
}

export function claimAutoReadResponse({ requestId, conversationId, voiceOriginated, enabled, muted, response, seenRequestIds }) {
  if (!voiceOriginated || !enabled || muted || !response || !requestId || !(seenRequestIds instanceof Set)) return false;
  const key = `${requestId}:${conversationId || 'new'}`;
  if (seenRequestIds.has(key)) return false;
  seenRequestIds.add(key);
  if (seenRequestIds.size > 100) seenRequestIds.delete(seenRequestIds.values().next().value);
  return true;
}

export function startSpeechOutput(text, { scope = globalThis, language = 'en-IN', onEnd, onError } = {}) {
  if (!isSpeechSynthesisSupported(scope)) return { supported: false, stop() {} };
  const utterance = new scope.SpeechSynthesisUtterance(String(text || ''));
  const responseText = String(text || '');
  const responseLanguage = /[\u0900-\u097f]/u.test(responseText) ? 'hi-IN' : language;
  utterance.lang = responseLanguage === 'hi-IN' ? 'hi-IN' : 'en-IN';
  utterance.onend = () => onEnd?.();
  utterance.onerror = (event) => onError?.(event?.error === 'not-allowed'
    ? 'The browser blocked automatic speech. Tap Read aloud to play this response.'
    : 'Speech playback could not finish.');
  const availableVoices = scope.speechSynthesis.getVoices?.() || [];
  const wanted = utterance.lang.toLowerCase();
  const base = wanted.split('-')[0];
  utterance.voice = availableVoices.find((voice) => String(voice.lang || '').toLowerCase() === wanted)
    || availableVoices.find((voice) => String(voice.lang || '').toLowerCase().startsWith(`${base}-`))
    || null;
  scope.speechSynthesis.cancel();
  try {
    scope.speechSynthesis.speak(utterance);
    return { supported: true, started: true, stop: () => scope.speechSynthesis.cancel() };
  } catch {
    onError?.('The browser blocked automatic speech. Tap Read aloud to play this response.');
    return { supported: true, started: false, stop: () => scope.speechSynthesis.cancel() };
  }
}
