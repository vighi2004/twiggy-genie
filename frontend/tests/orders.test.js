import assert from 'node:assert/strict';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { createCheckoutApi } from '../src/services/checkoutApi.js';
import { commerceApi } from '../src/services/commerceApi.js';

const calls = [];
const api = createCheckoutApi(async (...args) => { calls.push(args); return {}; });
await api.getOrders('jwt'); await api.getOrder('jwt', 'order/id'); await api.trackOrder('jwt', 'order/id'); await api.cancelOrder('jwt', 'order/id');
assert.deepEqual(calls.map(([path, options]) => [path, options.method || 'GET', options.token, options.body]), [
  ['/api/orders', 'GET', 'jwt', undefined], ['/api/orders/order%2Fid', 'GET', 'jwt', undefined],
  ['/api/orders/order%2Fid/track', 'GET', 'jwt', undefined], ['/api/orders/order%2Fid/cancel', 'POST', 'jwt', {}],
]);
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
} finally { await vite.close(); }
console.log('PASS: authenticated order API paths, safe Markdown, simulated success card, and cancelled delivery wording/style');
