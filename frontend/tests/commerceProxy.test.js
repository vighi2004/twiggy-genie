import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCommercePort } from '../config/commerceProxy.js';

test('proxy follows backend PORT without echoing unrelated environment values', () => {
  assert.equal(resolveCommercePort('JWT_SECRET=never-read\nPORT=5123\nMONGODB_URI=never-read'), 5123);
});

test('proxy resolves the actual local backend env port without exposing other values', () => {
  const backendEnvPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../backend/.env');
  const backendEnv = readFileSync(backendEnvPath, 'utf8');
  const port = resolveCommercePort(backendEnv);
  assert.ok(port >= 1 && port <= 65535);
});

test('proxy accepts quoted and whitespace-padded ports', () => {
  assert.equal(resolveCommercePort("PORT = '5300'  # local override"), 5300);
});

test('proxy uses backend default for absent or invalid port and accepts explicit safe override', () => {
  assert.equal(resolveCommercePort('NODE_ENV=development'), 5000);
  assert.equal(resolveCommercePort('PORT=70000'), 5000);
  assert.equal(resolveCommercePort('PORT=5000', '5400'), 5400);
  assert.equal(resolveCommercePort('PORT=5000', '0'), 5000);
});
