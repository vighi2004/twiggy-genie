export function createCheckoutApi(request) {
  return {
    getCart: (token) => request('/api/cart', { token }),
    addDish: (token, dishId, quantity, version) => request('/api/cart/items', { method: 'POST', token, body: { dish_id: dishId, quantity, version } }),
    updateQuantity: (token, dishId, quantity, version) => request(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: 'PATCH', token, body: { quantity, version } }),
    removeDish: (token, dishId, version) => request(`/api/cart/items/${encodeURIComponent(dishId)}?version=${encodeURIComponent(version)}`, { method: 'DELETE', token }),
    previewOrder: (token) => request('/api/orders/preview', { method: 'POST', token, body: {} }),
    approveHighValue: (token, confirmationId) => request(`/api/orders/confirmations/${encodeURIComponent(confirmationId)}/approve-high-value`, { method: 'POST', token, body: {} }),
    placeOrder: (token, confirmationId) => request('/api/orders/place', { method: 'POST', token, body: { confirmation_id: confirmationId } }),
    getOrders: (token) => request('/api/orders', { token }),
    getOrderPreferences: (token) => request('/api/orders/preferences', { token }),
    getTimeAwareRecommendations: (token, personalizationEnabled = true) => request(`/api/recommendations/time-aware?personalization_enabled=${personalizationEnabled ? 'true' : 'false'}`, { token }),
    getOrder: (token, orderId) => request(`/api/orders/${encodeURIComponent(orderId)}`, { token }),
    trackOrder: (token, orderId) => request(`/api/orders/${encodeURIComponent(orderId)}/track`, { token }),
    cancelOrder: (token, orderId) => request(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', token, body: {} }),
  };
}
