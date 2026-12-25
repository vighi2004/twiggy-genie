export function getProtectedRouteDecision({ isAuthenticated, status, pathname, search = '' }) {
  if (status === 'loading') return { kind: 'loading' };
  if (!isAuthenticated) {
    const from = `${pathname}${search}`;
    return { kind: 'redirect', to: `/login?returnTo=${encodeURIComponent(from)}`, state: { from } };
  }
  return { kind: 'allow' };
}
