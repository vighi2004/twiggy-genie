import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileApi } from '../src/services/profileApi.js';
import { getProtectedRouteDecision } from '../src/utils/protectedRouteDecision.js';
import { getAuthDestination, withAuthDestination } from '../src/utils/authReturnTo.js';
import {
  ALLERGEN_OPTIONS,
  DIETARY_PREFERENCES,
  PROFILE_CITIES,
  requestBrowserCoordinates,
  validateAddressDraft,
  validateProfileDraft,
} from '../src/utils/profileValidation.js';

test('profile validator accepts every supported diet and only canonical allergen values', () => {
  assert.deepEqual(DIETARY_PREFERENCES, ['veg', 'jain', 'eggetarian', 'nonveg']);
  assert.deepEqual(PROFILE_CITIES, ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']);
  for (const diet of DIETARY_PREFERENCES) {
    const result = validateProfileDraft({ name: '  Asha  ', city: 'Pune', dietaryPreference: diet, allergens: ALLERGEN_OPTIONS.map(({ value }) => value), defaultBudget: '100000' });
    assert.deepEqual(result.errors, {});
    assert.equal(result.value.name, 'Asha');
    assert.equal(result.value.dietaryPreference, diet);
    assert.equal(result.value.defaultBudget, 100000);
    assert.equal(result.value.allergens.length, 7);
  }
});

test('profile validator rejects invalid name, city, diet, allergens, duplicate restrictions, and budget boundaries', () => {
  const invalid = validateProfileDraft({ name: '  ', city: 'Kolkata', dietaryPreference: 'vegan', allergens: ['peanut', 'peanut', 'unknown'], defaultBudget: '0' });
  assert.deepEqual(Object.keys(invalid.errors).sort(), ['allergens', 'city', 'defaultBudget', 'dietaryPreference', 'name']);
  assert.match(invalid.errors.defaultBudget, /whole rupee/);
  for (const budget of ['-1', '100001', '500.5', '']) {
    assert.ok(validateProfileDraft({ name: 'A', city: 'Pune', dietaryPreference: 'veg', allergens: [], defaultBudget: budget }).errors.defaultBudget);
  }
});

test('address validator requires a complete address and enforces coordinate ranges', () => {
  const valid = validateAddressDraft({ label: 'Home', line: '12 Market Road', city: 'Pune', lat: '90', lng: '-180' });
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.value.lat, 90);
  assert.equal(valid.value.lng, -180);

  const invalid = validateAddressDraft({ label: 'x'.repeat(41), line: '12', city: 'Kolkata', lat: '', lng: '180.01' });
  assert.deepEqual(Object.keys(invalid.errors).sort(), ['city', 'label', 'lat', 'line', 'lng']);
});

test('geolocation is explicitly requested and uses only the browser-returned coordinates', async () => {
  let options;
  const coordinates = await requestBrowserCoordinates({
    getCurrentPosition(success, _failure, receivedOptions) {
      options = receivedOptions;
      success({ coords: { latitude: 18.5204, longitude: 73.8567 } });
    },
  });
  assert.deepEqual(coordinates, { lat: 18.5204, lng: 73.8567 });
  assert.equal(options.enableHighAccuracy, false);
  await assert.rejects(requestBrowserCoordinates({ getCurrentPosition: (_success, failure) => failure({ code: 1 }) }), /permission was declined/);
  await assert.rejects(requestBrowserCoordinates(null), /Location is unavailable/);
});

test('profile and address services use the authenticated Express contracts', async () => {
  const calls = [];
  const api = createProfileApi((path, options = {}) => {
    calls.push({ path, options });
    return Promise.resolve({ user: { _id: 'owner' } });
  });
  const token = 'session-token';
  await api.getProfile(token);
  await api.updateProfile(token, { name: 'Asha', city: 'Pune', dietaryPreference: 'jain', allergens: ['peanut'], defaultBudget: 700 });
  await api.createAddress(token, { label: 'Home', line: '12 Market Road', city: 'Pune', lat: 18.52, lng: 73.85 });
  await api.updateAddress(token, 'address-1', { line: '13 Market Road' });
  await api.deleteAddress(token, 'address-1');
  await api.setDefaultAddress(token, 'address-2');

  assert.deepEqual(calls.map(({ path, options }) => [options.method || 'GET', path]), [
    ['GET', '/api/profile'],
    ['PATCH', '/api/profile'],
    ['POST', '/api/profile/addresses'],
    ['PATCH', '/api/profile/addresses/address-1'],
    ['DELETE', '/api/profile/addresses/address-1'],
    ['PUT', '/api/profile/addresses/address-2/default'],
  ]);
  assert.ok(calls.every(({ options }) => options.token === token));
  assert.deepEqual(calls[1].options.body, { name: 'Asha', city: 'Pune', dietaryPreference: 'jain', allergens: ['peanut'], defaultBudget: 700 });
});

test('protected route decisions preserve the internal return path and reject anonymous access', () => {
  const invite = '/groups/join/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const decision = getProtectedRouteDecision({ isAuthenticated: false, status: 'anonymous', pathname: invite });
  assert.deepEqual(decision, {
    kind: 'redirect', to: `/login?returnTo=${encodeURIComponent(invite)}`, state: { from: invite },
  });
  const authLocation = { search: new URL(decision.to, 'https://twiggy.invalid').search, state: decision.state };
  assert.equal(getAuthDestination(authLocation), invite, 'URL-carried return survives auth route refreshes');
  assert.equal(withAuthDestination('/signup', invite), `/signup?returnTo=${encodeURIComponent(invite)}`);
  assert.equal(getAuthDestination({ search: '?returnTo=https%3A%2F%2Fevil.invalid', state: { from: '//evil.invalid' } }), '/', 'external return paths fail closed');
  assert.deepEqual(getProtectedRouteDecision({ isAuthenticated: false, status: 'loading', pathname: '/profile' }), { kind: 'loading' });
  assert.deepEqual(getProtectedRouteDecision({ isAuthenticated: true, status: 'authenticated', pathname: '/profile' }), { kind: 'allow' });
});
