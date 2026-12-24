export function createAuthApi(request) {
  return {
    login: (credentials) => request('/api/auth/login', { method: 'POST', body: credentials }),
    signup: (profile) => request('/api/auth/signup', { method: 'POST', body: profile }),
    getProfile: (token) => request('/api/auth/me', { token }),
  };
}
