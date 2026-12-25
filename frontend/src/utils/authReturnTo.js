const safeInternalPath = (value) => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
  ? value : '/';

export function getAuthDestination(location) {
  const queryDestination = new URLSearchParams(location.search || '').get('returnTo');
  return safeInternalPath(queryDestination || location.state?.from);
}

export function withAuthDestination(path, destination) {
  const safeDestination = safeInternalPath(destination);
  if (safeDestination === '/') return path;
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}returnTo=${encodeURIComponent(safeDestination)}`;
}
