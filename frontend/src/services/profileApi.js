export function createProfileApi(request) {
  return {
    getProfile: (token) => request('/api/profile', { token }),
    updateProfile: (token, profile) => request('/api/profile', { method: 'PATCH', body: profile, token }),
    createAddress: (token, address) => request('/api/profile/addresses', { method: 'POST', body: address, token }),
    updateAddress: (token, addressId, address) => request(`/api/profile/addresses/${encodeURIComponent(addressId)}`, { method: 'PATCH', body: address, token }),
    deleteAddress: (token, addressId) => request(`/api/profile/addresses/${encodeURIComponent(addressId)}`, { method: 'DELETE', token }),
    setDefaultAddress: (token, addressId) => request(`/api/profile/addresses/${encodeURIComponent(addressId)}/default`, { method: 'PUT', token }),
  };
}
