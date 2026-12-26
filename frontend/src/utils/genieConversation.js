export function createNewChatUiState({ busy = false, pending = null, pendingCancellation = null } = {}) {
  if (busy || pending || pendingCancellation) return null;
  return {
    conversationId: null,
    messages: [],
    catalog: {},
    catalogDetails: [],
    pending: null,
    pendingCancellation: null,
    draft: '',
    error: '',
    activity: [],
    voiceError: '',
    recording: false,
    voiceDraft: false,
  };
}

export function createConversationEventGate() {
  let generation = 0;
  let activeRequestId = null;
  return {
    begin(requestId) {
      activeRequestId = requestId;
      return generation;
    },
    accepts(requestGeneration, requestId) {
      return requestGeneration === generation && requestId === activeRequestId;
    },
    complete(requestGeneration, requestId) {
      if (requestGeneration !== generation || activeRequestId !== requestId) return false;
      activeRequestId = null;
      return true;
    },
    reset() {
      generation += 1;
      activeRequestId = null;
      return generation;
    },
  };
}
