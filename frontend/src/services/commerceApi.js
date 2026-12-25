import { createHttpClient } from './httpClient.js';
import { createAuthApi } from './authApi.js';
import { createProfileApi } from './profileApi.js';
import { createCatalogApi } from './catalogApi.js';
import { createCheckoutApi } from './checkoutApi.js';
import { createGroupOrderApi } from './groupOrderApi.js';

const baseUrl = import.meta.env?.VITE_COMMERCE_API_BASE_URL || '/commerce';
const request = createHttpClient(baseUrl);
const catalog = createCatalogApi((...args) => commerceApi.request(...args));
const checkout = createCheckoutApi((...args) => commerceApi.request(...args));
let sessionExpiredHandler = () => {};

export function setSessionExpiredHandler(handler) {
  sessionExpiredHandler = typeof handler === 'function' ? handler : () => {};
}

export const commerceApi = {
  request: async (...args) => {
    try {
      return await request(...args);
    } catch (error) {
      if (error.status === 401 && args[1]?.token) sessionExpiredHandler(error);
      throw error;
    }
  },
  auth: createAuthApi((...args) => commerceApi.request(...args)),
  profile: createProfileApi((...args) => commerceApi.request(...args)),
  health: () => request('/api/health'),
  restaurants: { search: catalog.searchRestaurants, getMenu: catalog.getMenu },
  checkout,
  groups: createGroupOrderApi((...args) => commerceApi.request(...args)),
  streamOrder: (token, orderId, { signal, onUpdate, onError }) => {
    const base = import.meta.env?.VITE_COMMERCE_API_BASE_URL || '/commerce';
    return fetch(`${base}/api/orders/${encodeURIComponent(orderId)}/events`, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal }).then(async (response) => {
      if (!response.ok || !response.body) {
        if (response.status === 401) sessionExpiredHandler({ status: 401, code: 'SESSION_EXPIRED' });
        throw new Error(`Order updates unavailable (${response.status}).`);
      }
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n'); buffer = events.pop() || '';
        for (const event of events) {
          const data = event.split('\n').find((line) => line.startsWith('data:'))?.slice(5).trim();
          if (data) { try { onUpdate(JSON.parse(data).order); } catch { /* Ignore malformed event frames and keep the connection bounded. */ } }
        }
      }
    }).catch((error) => { if (error.name !== 'AbortError') onError?.(error); });
  },
};
