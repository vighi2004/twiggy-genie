const imageSets = {
  biryani: ['/images/home-carousel/biryani.webp'],
  chinese: ['/images/home-carousel/chinese.webp'],
  desserts: ['/images/home-carousel/dessert.webp'],
  healthy: ['/images/home-carousel/healthy.webp'],
  'north indian': ['/images/home-carousel/thali.webp', '/images/home-carousel/paneer.webp'],
  seafood: ['/images/home-carousel/seafood.webp'],
  'south indian': ['/images/home-carousel/masala-dosa.webp'],
  'street food': ['/images/home-carousel/street-food.webp'],
};

const fallbackImage = '/images/home-carousel/thali.webp';

export function normalizeCuisine(cuisine) {
  return String(cuisine || '').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function stableHash(value) {
  let hash = 2166136261;
  for (const character of String(value || '')) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function representativeCuisineImage(cuisine, restaurantId) {
  const images = imageSets[normalizeCuisine(cuisine)];
  if (!images?.length) return fallbackImage;
  return images[stableHash(restaurantId || normalizeCuisine(cuisine)) % images.length];
}

export const supportedCuisineImageCategories = Object.freeze(Object.keys(imageSets));
