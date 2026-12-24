export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function createHttpClient(baseUrl) {
  return async function request(path, { token, body, ...options } = {}) {
    const headers = new Headers(options.headers || {});
    if (body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`${baseUrl}${path}`, { ...options, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json() : null;
    if (!response.ok) {
      const error = data?.error;
      throw new ApiError(error?.message || `Request failed (${response.status}).`, response.status, error?.code);
    }
    return data;
  };
}
