const EARTH_RADIUS_KM = 6371;
const DELIVERY_SPEED_KMH = 20;

function validCoordinatePair(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function haversineDistanceKm(from, to) {
  if (!from || !to || !validCoordinatePair(from.lat, from.lng) || !validCoordinatePair(to.lat, to.lng)) return null;
  const radians = (degrees) => degrees * Math.PI / 180;
  const deltaLat = radians(to.lat - from.lat);
  const deltaLng = radians(to.lng - from.lng);
  const fromLat = radians(from.lat);
  const toLat = radians(to.lat);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(fromLat) * Math.cos(toLat) * Math.sin(deltaLng / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return EARTH_RADIUS_KM * 2 * Math.asin(Math.sqrt(clamped));
}

export function estimatedTravelMinutes(distanceKm) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return null;
  return Math.ceil(distanceKm / DELIVERY_SPEED_KMH * 60);
}

export function estimatedDeliveryMinutes(prepMinutes, distanceKm) {
  if (!Number.isInteger(prepMinutes) || prepMinutes < 0) return null;
  const travelMinutes = estimatedTravelMinutes(distanceKm);
  return travelMinutes === null ? null : prepMinutes + travelMinutes;
}

export function validCoordinates(point) {
  return Boolean(point && validCoordinatePair(point.lat, point.lng));
}

