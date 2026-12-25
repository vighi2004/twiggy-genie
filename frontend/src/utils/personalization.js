const storageKey = (userId) => `twiggy.personalization.${encodeURIComponent(String(userId || 'anonymous'))}`;

export function isPersonalizationEnabled(userId) {
  try { return globalThis.localStorage?.getItem(storageKey(userId)) !== 'off'; }
  catch { return true; }
}

export function setPersonalizationEnabled(userId, enabled) {
  try { globalThis.localStorage?.setItem(storageKey(userId), enabled ? 'on' : 'off'); }
  catch { /* A blocked browser store leaves personalization at its default. */ }
}
