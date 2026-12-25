import assert from 'node:assert/strict';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { createCheckoutApi } from '../src/services/checkoutApi.js';
import { commerceApi } from '../src/services/commerceApi.js';

const calls = [];
const api = createCheckoutApi(async (...args) => { calls.push(args); return {}; });
await api.getOrders('jwt'); await api.getOrder('jwt', 'order/id'); await api.trackOrder('jwt', 'order/id'); await api.cancelOrder('jwt', 'order/id');
assert.deepEqual(calls.map(([path, options]) => [path, options.method || 'GET', options.token, options.body]), [
  ['/api/orders', 'GET', 'jwt', undefined], ['/api/orders/order%2Fid', 'GET', 'jwt', undefined],
  ['/api/orders/order%2Fid/track', 'GET', 'jwt', undefined], ['/api/orders/order%2Fid/cancel', 'POST', 'jwt', {}],
]);
await api.getTimeAwareRecommendations('jwt', false);
assert.deepEqual(calls.at(-1), ['/api/recommendations/time-aware?personalization_enabled=false', { token: 'jwt' }]);
const originalFetch = globalThis.fetch;
let streamRequest;
const receivedOrders = [];
globalThis.fetch = async (url, options) => {
  streamRequest = { url, options };
  const encoded = new TextEncoder().encode('data: {"order":{"order_id":"0123456789abcdef01234567","status":"PLACED"}}\n\n');
  return new Response(new ReadableStream({ start(controller) { controller.enqueue(encoded); controller.close(); } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};
try {
  const controller = new AbortController();
  await commerceApi.streamOrder('jwt', '0123456789abcdef01234567', { signal: controller.signal, onUpdate: (order) => receivedOrders.push(order) });
  assert.equal(streamRequest.url, '/commerce/api/orders/0123456789abcdef01234567/events');
  assert.equal(streamRequest.options.headers.Authorization, 'Bearer jwt');
  assert.equal(receivedOrders[0].status, 'PLACED', 'client parses and dispatches canonical SSE data');
} finally { globalThis.fetch = originalFetch; }

const vite = await createServer({ configFile: fileURLToPath(new URL('../vite.config.js', import.meta.url)), server: { middlewareMode: true }, appType: 'custom' });
try {
  const { SafeMarkdown, OrderSuccess } = await vite.ssrLoadModule('/src/pages/GeniePage.jsx');
  const { OrderSummary, Status, Fact } = await vite.ssrLoadModule('/src/pages/OrdersPage.jsx');
  const { MealPeriodRecommendations } = await vite.ssrLoadModule('/src/pages/HomePage.jsx');
  const { default: HomeHeroCarousel, HOME_HERO_SLIDES, canAutoAdvance } = await vite.ssrLoadModule('/src/components/HomeHeroCarousel.jsx');
  const html = renderToStaticMarkup(React.createElement(SafeMarkdown, { text: '| Dish | Price |\n|---|---:|\n| **Idli** | ₹80 |\n\n- Fresh\n- *Warm*\n\n<script>alert(1)</script>' }));
  assert.match(html, /<table>/); assert.match(html, /<strong>Idli<\/strong>/); assert.match(html, /<ul>/); assert.match(html, /<em>Warm<\/em>/);
  assert.ok(!html.includes('<script>'), 'raw HTML must not render');
  const orderHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(OrderSuccess, { order: { order_id: '0123456789abcdef01234567', total: 180, status: 'PLACED' } })));
  for (const expected of ['Order placed · simulated', '0123456789abcdef01234567', '₹180', 'PLACED', 'Track order']) assert.ok(orderHtml.includes(expected));
  const cancelledHtml = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(OrderSummary, { order: { order_id: '0123456789abcdef01234567', restaurant: { name: 'Test Kitchen' }, items: [{ name: 'Bowl', quantity: 2 }], placed_at: '2026-12-24T10:00:00Z', estimated_delivery_at: '2026-12-24T11:00:00Z', total: 100, status: 'CANCELLED' } })));
  assert.match(cancelledHtml, /Delivery cancelled/); assert.ok(!cancelledHtml.includes('ETA ')); assert.match(cancelledHtml, /bg-\[#fff0e9\]/);
  const cancelledStatus = renderToStaticMarkup(React.createElement(Status, { status: 'CANCELLED' }));
  assert.match(cancelledStatus, /Delivery cancelled/); assert.match(cancelledStatus, /text-\[#873e2c\]/);
  const cancelledFact = renderToStaticMarkup(React.createElement(Fact, { label: 'Delivery', value: 'Delivery cancelled' }));
  assert.match(cancelledFact, /Delivery cancelled/);
  const mealHtml = renderToStaticMarkup(React.createElement(MealPeriodRecommendations, { data: { meal_label: 'Lunch', picks: [{ dish_id: 'D0001', name: 'Veg Thali', price: 220, restaurant_name: 'Fresh House', cuisine: 'North Indian' }] } }));
  assert.match(mealHtml, /Lunch picks for you/); assert.match(mealHtml, /Veg Thali/); assert.match(mealHtml, /Fresh House/);
  const noMealHtml = renderToStaticMarkup(React.createElement(MealPeriodRecommendations, { data: { meal_label: 'Late-night meals', picks: [], message: 'No restaurants are open.' } }));
  assert.match(noMealHtml, /No restaurants are open/);
  const carouselHtml = renderToStaticMarkup(React.createElement(HomeHeroCarousel));
  assert.match(carouselHtml, /Food photography carousel/); assert.match(carouselHtml, /Pause slideshow/);
  assert.match(carouselHtml, /Indian thali with dal, rice, roti and fresh salad/);
  for (const label of ['Indian thali', 'Biryani', 'Masala dosa', 'Paneer meal', 'Indian dessert']) assert.ok(carouselHtml.includes(`Show ${label}`));
  assert.equal((carouselHtml.match(/<img /g) || []).length, 1, 'only the first hero image is rendered before progressive preload');
  assert.equal(HOME_HERO_SLIDES.length, 5);
  for (const slide of HOME_HERO_SLIDES) {
    const fileName = slide.src.split('/').at(-1);
    const assetPath = new URL(`../public/images/home-carousel/${fileName}`, import.meta.url);
    assert.ok(existsSync(assetPath), `${fileName} is stored locally`);
    const bytes = readFileSync(assetPath);
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF'); assert.equal(bytes.subarray(8, 12).toString(), 'WEBP');
    assert.ok(bytes.length < 250_000, `${fileName} is optimized`);
  }
  assert.equal(canAutoAdvance({ reducedMotion: false, manuallyPaused: false, hovered: false, keyboardFocused: false, documentVisible: true }), true);
  for (const state of [
    { reducedMotion: true }, { manuallyPaused: true }, { hovered: true },
    { keyboardFocused: true }, { documentVisible: false },
  ]) assert.equal(canAutoAdvance({ reducedMotion: false, manuallyPaused: false, hovered: false, keyboardFocused: false, documentVisible: true, ...state }), false);
  const css = readFileSync(new URL('../src/styles/index.css', import.meta.url), 'utf8');
  assert.match(css, /opacity 600ms ease/); assert.match(css, /prefers-reduced-motion: reduce/);
} finally { await vite.close(); }
console.log('PASS: authenticated order API paths, safe Markdown, simulated success card, and cancelled delivery wording/style');
