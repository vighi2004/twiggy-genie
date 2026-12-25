const INVITE_CODE = /^[A-Za-z0-9_-]{43}$/;

export function parseGroupInvitation(value, currentOrigin = globalThis.location?.origin || 'https://twiggy.invalid') {
  const text = typeof value === 'string' ? value.trim() : '';
  if (INVITE_CODE.test(text)) return text;
  try {
    const url = new URL(text, currentOrigin);
    if (url.origin !== currentOrigin) return null;
    const match = /^\/groups\/join\/([A-Za-z0-9_-]{43})\/?$/.exec(url.pathname);
    return match?.[1] || null;
  } catch {
    return null;
  }
}
