export function queryString(filters = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== '' && value !== undefined && value !== null) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

export function createCatalogApi(request) {
  return {
    searchRestaurants: (token, filters = {}) => request(`/api/restaurants${queryString(filters)}`, { token }),
    getRestaurant: (token, restaurantId) => request(`/api/restaurants/${encodeURIComponent(restaurantId)}`, { token }),
    getMenu: (token, restaurantId, filters = {}) => request(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu${queryString(filters)}`, { token }),
  };
}
