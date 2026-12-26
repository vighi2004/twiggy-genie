import { representativeCuisineImage } from '../utils/cuisineImages.js';

export default function RepresentativeCuisineImage({ cuisine, restaurantId, restaurantName, className = '' }) {
  const label = cuisine || 'Indian';
  const restaurantText = restaurantName ? ` for ${restaurantName}` : '';
  return <img
    src={representativeCuisineImage(cuisine, restaurantId)}
    alt={`Representative ${label} food image${restaurantText}; not an actual photograph of the restaurant.`}
    loading="lazy"
    decoding="async"
    className={className}
  />;
}
