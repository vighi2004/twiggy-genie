export function createGroupOrderApi(request) {
  return {
    list: (token) => request('/api/groups', { token }),
    create: (token, restaurantId) => request('/api/groups', { method: 'POST', body: { restaurant_id: restaurantId }, token }),
    join: (token, inviteCode) => request('/api/groups/join', { method: 'POST', body: { invite_code: inviteCode }, token }),
    get: (token, groupId) => request(`/api/groups/${encodeURIComponent(groupId)}`, { token }),
    setContribution: (token, groupId, dishId, quantity, version) => request(
      `/api/groups/${encodeURIComponent(groupId)}/contributions/${encodeURIComponent(dishId)}`,
      { method: 'PUT', body: { quantity, version }, token }),
    removeContribution: (token, groupId, dishId, version) => request(
      `/api/groups/${encodeURIComponent(groupId)}/contributions/${encodeURIComponent(dishId)}?version=${encodeURIComponent(version)}`,
      { method: 'DELETE', token }),
    preview: (token, groupId, version) => request(`/api/groups/${encodeURIComponent(groupId)}/preview`, { method: 'POST', body: { version }, token }),
    approve: (token, groupId, confirmationId, stage, decision = 'approve') => request(
      `/api/groups/${encodeURIComponent(groupId)}/approval`,
      { method: 'POST', body: { confirmation_id: confirmationId, stage, decision }, token }),
    place: (token, groupId, confirmationId) => request(`/api/groups/${encodeURIComponent(groupId)}/place`, {
      method: 'POST', body: { confirmation_id: confirmationId }, token,
    }),
  };
}
