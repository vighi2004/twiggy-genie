import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { createCatalogApi } from '../src/services/catalogApi.js';
import { createCheckoutApi } from '../src/services/checkoutApi.js';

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
await checkout.getCart('user-token');
await checkout.addDish('user-token', 'D0001', 2, 7);
await checkout.updateQuantity('user-token', 'D0001', 3, 8);
await checkout.removeDish('user-token', 'D0001', 9);
await checkout.previewOrder('user-token');
await checkout.approveHighValue('user-token', 'opaque-confirmation-id');
await checkout.placeOrder('user-token', 'opaque-confirmation-id');
assert.deepEqual(calls.slice(3).map(([path, options]) => [path, options.method || 'GET', options.body, options.token]), [
  ['/api/cart', 'GET', undefined, 'user-token'],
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
  const { CartLine, PreviewPanel } = await vite.ssrLoadModule('/src/pages/CartPage.jsx');
  const menuDish = { id: 'D0001', name: 'Paneer thali', veg_type: 'veg', jain_friendly: true, allergens: ['dairy'], price: 275, prep_minutes: 18, rating: 4.6, etaMinutes: 42 };
  const html = renderToStaticMarkup(React.createElement(DishCard, { dish: menuDish, restaurantOpen: true }));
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
} finally {
  await vite.close();
}
console.log('PASS: catalog API auth/filter serialization, canonical menu IDs, and safe dish rendering.');
