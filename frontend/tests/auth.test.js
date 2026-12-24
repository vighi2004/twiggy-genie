import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthApi } from '../src/services/authApi.js';
import { createHttpClient, ApiError } from '../src/services/httpClient.js';
import { getJwtExpiryMs } from '../src/services/authSession.js';

test('auth API uses the existing Express auth routes and forwards the bearer only to profile retrieval', async () => {
  const calls = [];
  const api = createAuthApi((path, options) => {
    calls.push({ path, options });
    return Promise.resolve({ token: 'jwt' });
  });

  await api.login({ email: 'person@example.com', password: 'a-long-password' });
  await api.signup({ name: 'Person', email: 'person@example.com', password: 'a-long-password', city: 'Pune' });
  await api.getProfile('jwt');

  assert.equal(calls[0].path, '/api/auth/login');
  assert.equal(calls[1].path, '/api/auth/signup');
  assert.equal(calls[2].path, '/api/auth/me');
  assert.deepEqual(calls[2].options, { token: 'jwt' });
  assert.equal(calls[0].options.token, undefined);
});

test('HTTP client sends JSON and the bearer in Authorization, never in the URL', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ token: 'session' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const request = createHttpClient('/commerce');
  await request('/api/auth/login', { method: 'POST', body: { email: 'a@b.test', password: 'long-password' } });
  await request('/api/auth/me', { token: 'private-jwt' });

  assert.equal(captured.url, '/commerce/api/auth/me');
  assert.equal(captured.options.headers.get('authorization'), 'Bearer private-jwt');
  assert.equal(captured.url.includes('private-jwt'), false);
});

test('HTTP client exposes safe structured API errors', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

  await assert.rejects(createHttpClient('/commerce')('/api/auth/login', { method: 'POST', body: {} }), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 401);
    assert.equal(error.code, 'INVALID_CREDENTIALS');
    return true;
  });
});

test('JWT expiry is decoded for local session expiry UX and malformed tokens fail closed', () => {
  const payload = btoa(JSON.stringify({ sub: 'user-id', exp: 2_000_000_000 })).replace(/=/g, '');
  assert.equal(getJwtExpiryMs(`header.${payload}.signature`), 2_000_000_000_000);
  assert.equal(getJwtExpiryMs('not-a-jwt'), null);
});
