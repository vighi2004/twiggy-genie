import assert from 'node:assert/strict';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFileSync, statSync } from 'node:fs';
import { createCatalogApi } from '../src/services/catalogApi.js';
import { createCheckoutApi } from '../src/services/checkoutApi.js';
import { createGroupOrderApi } from '../src/services/groupOrderApi.js';
import { parseGroupInvitation } from '../src/utils/groupInvitations.js';
import { normalizeCuisine, representativeCuisineImage, supportedCuisineImageCategories } from '../src/utils/cuisineImages.js';

const restaurantDataset = JSON.parse(readFileSync(new URL('../../dataset/restaurants.json', import.meta.url), 'utf8'));
const datasetCuisines = new Set(restaurantDataset.map((restaurant) => normalizeCuisine(restaurant.cuisine)));
assert.deepEqual([...datasetCuisines].sort(), [...supportedCuisineImageCategories].sort(), 'every supplied cuisine category has an explicit image mapping');
for (const cuisine of datasetCuisines) {
  const selected = representativeCuisineImage(cuisine, 'R0001');
  const imagePath = new URL(`../public${selected}`, import.meta.url);
  const bytes = readFileSync(imagePath);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', `${cuisine} image is a local WebP asset`);
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', `${cuisine} image has a valid WebP signature`);
  assert.ok(statSync(imagePath).size < 300_000, `${cuisine} image is optimized for the frontend`);
}
assert.equal(representativeCuisineImage('Uncatalogued cuisine', 'R0001'), '/images/home-carousel/thali.webp', 'unknown cuisines use a reliable local fallback');
assert.equal(representativeCuisineImage('  NORTH--Indian ', 'R0007'), representativeCuisineImage('North Indian', 'R0007'), 'normalized cuisine and restaurant ID produce a stable image');
assert.ok(new Set(Array.from({ length: 20 }, (_, index) => representativeCuisineImage('North Indian', `R${index}`))).size > 1, 'multi-image cuisines vary deterministically by restaurant ID');

const calls = [];
const api = createCatalogApi(async (...args) => { calls.push(args); return { items: [], page: 1, pages: 0, total: 0 }; });
await api.searchRestaurants('user-token', { name: 'Dosa & idli', cuisine: 'South Indian', price_band: 2, min_rating: 4, availability: true, max_distance_km: 8.5, max_eta_minutes: 45, sort: 'eta', page: 2, limit: 9, empty: '' });
assert.equal(calls[0][0], '/api/restaurants?name=Dosa+%26+idli&cuisine=South+Indian&price_band=2&min_rating=4&availability=true&max_distance_km=8.5&max_eta_minutes=45&sort=eta&page=2&limit=9');
assert.equal(calls[0][1].token, 'user-token');
await api.getRestaurant('user-token', 'R002');
assert.equal(calls[1][0], '/api/restaurants/R002');
assert.equal(calls[1][1].token, 'user-token');
await api.getMenu('user-token', 'R001/unsafe', { veg_type: 'veg', jain: true, allergens: 'peanut,soy', min_price: 100, max_price: 500, min_rating: 4 });
assert.equal(calls[2][0], '/api/restaurants/R001%2Funsafe/menu?veg_type=veg&jain=true&allergens=peanut%2Csoy&min_price=100&max_price=500&min_rating=4');
const checkout = createCheckoutApi(async (...args) => { calls.push(args); return {}; });
const groups = createGroupOrderApi(async (...args) => { calls.push(args); return { groups: [] }; });
await groups.list('group-token');
await groups.join('group-token', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
assert.deepEqual(calls.slice(-2).map(([path, options]) => [path, options.method || 'GET', options.token]), [
  ['/api/groups', 'GET', 'group-token'], ['/api/groups/join', 'POST', 'group-token'],
]);
const contributionStart = calls.length;
await groups.setContribution('group-token', 'group-a', 'D0001', 2, 4);
await groups.setContribution('group-token', 'group-a', 'D0002', 1, 5);
await groups.removeContribution('group-token', 'group-a', 'D0001', 6);
assert.deepEqual(calls.slice(contributionStart).map(([path, options]) => [path, options.method, options.body, options.token]), [
  ['/api/groups/group-a/contributions/D0001', 'PUT', { quantity: 2, version: 4 }, 'group-token'],
  ['/api/groups/group-a/contributions/D0002', 'PUT', { quantity: 1, version: 5 }, 'group-token'],
  ['/api/groups/group-a/contributions/D0001?version=6', 'DELETE', undefined, 'group-token'],
], 'mutations preserve the selected canonical dish ID and expected version');
assert.equal(parseGroupInvitation('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
assert.equal(parseGroupInvitation('https://twiggy.test/groups/join/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'https://twiggy.test'), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
assert.equal(parseGroupInvitation('https://attacker.test/groups/join/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'https://twiggy.test'), null);
assert.equal(parseGroupInvitation('not an invitation'), null);
const checkoutStart = calls.length;
await checkout.getCart('user-token');
await checkout.getOrderPreferences('user-token');
await checkout.addDish('user-token', 'D0001', 2, 7);
await checkout.updateQuantity('user-token', 'D0001', 3, 8);
await checkout.removeDish('user-token', 'D0001', 9);
await checkout.previewOrder('user-token');
await checkout.approveHighValue('user-token', 'opaque-confirmation-id');
await checkout.placeOrder('user-token', 'opaque-confirmation-id');
assert.deepEqual(calls.slice(checkoutStart).map(([path, options]) => [path, options.method || 'GET', options.body, options.token]), [
  ['/api/cart', 'GET', undefined, 'user-token'],
  ['/api/orders/preferences', 'GET', undefined, 'user-token'],
  ['/api/cart/items', 'POST', { dish_id: 'D0001', quantity: 2, version: 7 }, 'user-token'],
  ['/api/cart/items/D0001', 'PATCH', { quantity: 3, version: 8 }, 'user-token'],
  ['/api/cart/items/D0001?version=9', 'DELETE', undefined, 'user-token'],
  ['/api/orders/preview', 'POST', {}, 'user-token'],
  ['/api/orders/confirmations/opaque-confirmation-id/approve-high-value', 'POST', {}, 'user-token'],
  ['/api/orders/place', 'POST', { confirmation_id: 'opaque-confirmation-id' }, 'user-token'],
]);

const vite = await createServer({ configFile: fileURLToPath(new URL('../vite.config.js', import.meta.url)), server: { middlewareMode: true }, appType: 'custom' });
try {
  const { DishCard } = await vite.ssrLoadModule('/src/pages/RestaurantMenuPage.jsx');
  const { RestaurantCard } = await vite.ssrLoadModule('/src/pages/RestaurantDiscoveryPage.jsx');
  const menuPageSource = readFileSync(new URL('../src/pages/RestaurantMenuPage.jsx', import.meta.url), 'utf8');
  assert.match(menuPageSource, /<RepresentativeCuisineImage cuisine=\{restaurant\.cuisine\} restaurantId=\{restaurant\.id\}/, 'restaurant detail header selects imagery from canonical cuisine and restaurant ID');
  const { CartLine, PreviewPanel } = await vite.ssrLoadModule('/src/pages/CartPage.jsx');
  const { PersonalizedRecommendations } = await vite.ssrLoadModule('/src/pages/HomePage.jsx');
  const { MealPeriodRecommendations } = await vite.ssrLoadModule('/src/pages/HomePage.jsx');
  const { default: RepresentativeCuisineImage } = await vite.ssrLoadModule('/src/components/RepresentativeCuisineImage.jsx');
  const { default: AppShell } = await vite.ssrLoadModule('/src/components/navigation/AppShell.jsx');
  const { groupContributionChange } = await vite.ssrLoadModule('/src/pages/GroupOrderPage.jsx');
  const { GroupCheckoutPreview } = await vite.ssrLoadModule('/src/pages/GroupOrderPage.jsx');
  const { default: AppErrorBoundary } = await vite.ssrLoadModule('/src/components/routing/AppErrorBoundary.jsx');
  const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const menuDish = { id: 'D0001', name: 'Paneer thali', veg_type: 'veg', jain_friendly: true, allergens: ['dairy'], price: 275, prep_minutes: 18, rating: 4.6, etaMinutes: 42 };
  const html = renderToStaticMarkup(React.createElement(DishCard, { dish: menuDish, restaurantOpen: true }));
  const representativeHtml = renderToStaticMarkup(React.createElement(RepresentativeCuisineImage, { cuisine: 'Chinese', restaurantId: 'R-CHN', restaurantName: 'Wok House' }));
  assert.match(representativeHtml, /\/images\/home-carousel\/chinese\.webp/);
  assert.match(representativeHtml, /loading="lazy"/);
  assert.match(representativeHtml, /not an actual photograph of the restaurant/);
  const listingHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(RestaurantCard, { restaurant: { id: 'R-SEA', name: 'Coastal Kitchen', cuisine: 'Seafood', city: 'Mumbai', is_open: true, rating: 4.5, price_band: 2, etaMinutes: 35, distanceKm: 2.2, prepMinutes: 20 } })));
  assert.match(listingHtml, /\/images\/home-carousel\/seafood\.webp/);
  assert.match(listingHtml, /Representative image · not this restaurant/);
  const mealPicksHtml = renderToStaticMarkup(React.createElement(MealPeriodRecommendations, { data: { meal_label: 'Lunch', picks: [{ dish_id: 'D1001', restaurant_id: 'R-SEA', name: 'Fish curry', restaurant_name: 'Coastal Kitchen', cuisine: 'Seafood', price: 240 }] } }));
  assert.match(mealPicksHtml, /\/images\/home-carousel\/seafood\.webp/);
  assert.match(mealPicksHtml, /Representative image · not this restaurant/);
  for (const expected of ['Paneer thali', 'Vegetarian', 'Jain friendly', 'Allergens: dairy', '₹275', 'Prep: about 18 min', 'about 42 min']) assert.ok(html.includes(expected), `menu rendering should include ${expected}`);
  const closedHtml = renderToStaticMarkup(React.createElement(DishCard, { dish: { ...menuDish, allergens: undefined }, restaurantOpen: false }));
  assert.ok(closedHtml.includes('Not fully listed'));
  assert.ok(closedHtml.includes('Unavailable while this restaurant is closed.'));
  assert.ok(closedHtml.includes('Not marked Jain friendly') === false);
  const cartHtml = renderToStaticMarkup(React.createElement(CartLine, { item: { dish_id: 'D0001', name: 'Paneer thali', quantity: 2, unit_price: 275, line_total: 550 } }));
  for (const expected of ['Paneer thali', '₹275 each', '₹550 line total', 'Decrease Paneer thali', 'Increase Paneer thali']) assert.ok(cartHtml.includes(expected), `cart rendering should include ${expected}`);
  const preview = { confirmation_id: 'opaque-confirmation-id', restaurant: { name: 'Dosa Junction' }, address: { line: '12 Main Road', city: 'Pune' }, items: [{ dish_id: 'D0001', name: 'Paneer thali', quantity: 2, line_total: 550 }], total: 550, eta_minutes: 38, cart_version: 10, expires_at: new Date(Date.now() + 60_000).toISOString(), additional_approval_required: false };
  const reviewHtml = renderToStaticMarkup(React.createElement(PreviewPanel, { preview, expired: false, highValueApproved: false, disabled: false, onApprove() {}, onPlace() {}, onRefresh() {}, onCancel() {} }));
  for (const expected of ['Order preview', '12 Main Road', 'Pune', '₹550', 'about 38 min', 'Place this order']) assert.ok(reviewHtml.includes(expected), `preview rendering should include ${expected}`);
  const highValueHtml = renderToStaticMarkup(React.createElement(PreviewPanel, { preview: { ...preview, total: 2200, additional_approval_required: true }, expired: false, highValueApproved: false, disabled: false, onApprove() {}, onPlace() {}, onRefresh() {}, onCancel() {} }));
  assert.ok(highValueHtml.includes('Approve order over ₹2,000'));
  assert.ok(!highValueHtml.includes('Place this order'));
  const expiredHtml = renderToStaticMarkup(React.createElement(PreviewPanel, { preview, expired: true, highValueApproved: false, disabled: false, onApprove() {}, onPlace() {}, onRefresh() {}, onCancel() {} }));
  assert.ok(expiredHtml.includes('Preview expired.'));
  assert.ok(expiredHtml.includes('Get a fresh preview'));
  const recommendations = { data: { available: true, completed_order_count: 3,
    cuisines: [{ name: 'South Indian', orders: 2 }],
    dishes: [{ name: 'Masala Dosa', restaurant_name: 'Dosa House' }],
    typical_spend: { low: 200, high: 400 } } };
  const personalizedHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(PersonalizedRecommendations, { preferences: recommendations, enabled: true, onToggle() {} })));
  assert.match(personalizedHtml, /Recommendations from your delivered orders/);
  assert.match(personalizedHtml, /South Indian/);
  assert.match(personalizedHtml, /Masala Dosa/);
  assert.match(personalizedHtml, /Find a current match/);
  const optedOutHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(PersonalizedRecommendations, { preferences: recommendations, enabled: false, onToggle() {} })));
  assert.match(optedOutHtml, /not used for recommendations/);
  assert.doesNotMatch(optedOutHtml, /Masala Dosa/);
  const navClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const navigationHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(QueryClientProvider, { client: navClient },
      React.createElement(AuthProvider, null, React.createElement(AppShell, null, React.createElement('p', null, 'content'))))));
  assert.match(navigationHtml, /My Groups/, 'My Groups is present in desktop and mobile navigation');
  assert.deepEqual(groupContributionChange('D0001', 1, 7, 'decrement'), { dishId: 'D0001', version: 7, remove: true }, 'decrement at one removes the selected canonical dish');
  assert.deepEqual(groupContributionChange('D0002', 3, 7, 'increment'), { dishId: 'D0002', quantity: 4, version: 7 }, 'increment stays bound to its explicit dish ID');
  assert.deepEqual(groupContributionChange('D0001', 4, 8, 'decrement'), { dishId: 'D0001', quantity: 3, version: 8 });
  assert.deepEqual(groupContributionChange('D0002', 2, 8, 'remove'), { dishId: 'D0002', version: 8, remove: true });
  const groupPreview = { items: [{ dish_id: 'D0001', name: 'Samosa', quantity: 2 }], total: 300,
    address: { line: '12 Main Road', city: 'Mumbai' }, eta_minutes: 24,
    expires_at: new Date(Date.now() + 60_000).toISOString(), high_value: false,
    primary_approved: false, high_value_approved: false };
  const groupPreviewHtml = renderToStaticMarkup(React.createElement(GroupCheckoutPreview, {
    preview: groupPreview, busy: false, onApprove() {}, onApproveHighValue() {}, onPlace() {}, onReject() {},
  }));
  for (const expected of ['Review server preview', 'Samosa', 'Approve group preview', 'Reject preview']) {
    assert.ok(groupPreviewHtml.includes(expected), `group preview renders ${expected}`);
  }
  assert.match(groupPreviewHtml, /<svg/, 'approval and rejection icons resolve during render');
  const highValuePreviewHtml = renderToStaticMarkup(React.createElement(GroupCheckoutPreview, {
    preview: { ...groupPreview, high_value: true, primary_approved: true }, busy: false,
    onApprove() {}, onApproveHighValue() {}, onPlace() {}, onReject() {},
  }));
  assert.match(highValuePreviewHtml, /Approve high-value order separately/);
  assert.match(highValuePreviewHtml, /Reject preview/);
  const approvedPreviewHtml = renderToStaticMarkup(React.createElement(GroupCheckoutPreview, {
    preview: { ...groupPreview, primary_approved: true }, busy: false,
    onApprove() {}, onApproveHighValue() {}, onPlace() {}, onReject() {},
  }));
  assert.match(approvedPreviewHtml, /Place group order/);
  assert.match(approvedPreviewHtml, /Reject preview/);
  class FailedBoundary extends AppErrorBoundary { state = { failed: true }; }
  const boundaryHtml = renderToStaticMarkup(React.createElement(FailedBoundary, null, React.createElement('p', null, 'hidden child')));
  assert.match(boundaryHtml, /This page ran into a problem/);
  assert.match(boundaryHtml, /Reload Twiggy/);
  assert.doesNotMatch(boundaryHtml, /hidden child/);
} finally {
  await vite.close();
}
console.log('PASS: catalog API auth/filter serialization, canonical menu IDs, and safe dish rendering.');
