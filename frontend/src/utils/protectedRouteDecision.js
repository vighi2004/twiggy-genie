export function getProtectedRouteDecision({ isAuthenticated, status, pathname, search = '' }) {
  if (status === 'loading') return { kind: 'loading' };
  if (!isAuthenticated) return { kind: 'redirect', to: '/login', state: { from: `${pathname}${search}` } };
  return { kind: 'allow' };
}
