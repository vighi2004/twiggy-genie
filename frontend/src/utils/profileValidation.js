export const PROFILE_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const DIETARY_PREFERENCES = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const ALLERGEN_OPTIONS = [
  { value: 'gluten', label: 'Gluten' },
  { value: 'tree_nut', label: 'Tree nuts' },
  { value: 'peanut', label: 'Peanuts' },
  { value: 'soy', label: 'Soy' },
  { value: 'dairy', label: 'Dairy' },
  { value: 'egg', label: 'Egg' },
  { value: 'shellfish', label: 'Shellfish' },
];

export function validateProfileDraft(draft) {
  const errors = {};
  const name = draft.name.trim();
  const budget = Number(draft.defaultBudget);
  if (!name || name.length > 100) errors.name = 'Enter a name between 1 and 100 characters.';
  if (!PROFILE_CITIES.includes(draft.city)) errors.city = 'Choose a supported city.';
  if (!DIETARY_PREFERENCES.includes(draft.dietaryPreference)) errors.dietaryPreference = 'Choose a supported dietary preference.';
  if (!Array.isArray(draft.allergens) || draft.allergens.some((value) => !ALLERGEN_OPTIONS.some((option) => option.value === value))
    || new Set(draft.allergens).size !== draft.allergens.length) errors.allergens = 'Choose only supported allergen restrictions.';
  if (!Number.isInteger(budget) || budget < 1 || budget > 100000) errors.defaultBudget = 'Enter a whole rupee amount from 1 to 100,000.';
  return {
    errors,
    value: { name, city: draft.city, dietaryPreference: draft.dietaryPreference, allergens: Array.isArray(draft.allergens) ? [...draft.allergens] : [], defaultBudget: budget },
  };
}

export function validateAddressDraft(draft) {
  const errors = {};
  const label = draft.label.trim();
  const line = draft.line.trim();
  const latitude = draft.lat.trim();
  const longitude = draft.lng.trim();
  const lat = latitude === '' ? NaN : Number(latitude);
  const lng = longitude === '' ? NaN : Number(longitude);
  if (label.length > 40) errors.label = 'Keep the label to 40 characters or fewer.';
  if (line.length < 3 || line.length > 200) errors.line = 'Enter an address between 3 and 200 characters.';
  if (!PROFILE_CITIES.includes(draft.city)) errors.city = 'Choose a supported city.';
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) errors.lat = 'Enter a latitude from -90 to 90.';
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) errors.lng = 'Enter a longitude from -180 to 180.';
  return { errors, value: { ...(label ? { label } : {}), line, city: draft.city, lat, lng } };
}

export function requestBrowserCoordinates(geolocation = globalThis.navigator?.geolocation) {
  return new Promise((resolve, reject) => {
    if (!geolocation?.getCurrentPosition) {
      reject(new Error('Location is unavailable in this browser. Enter coordinates manually.'));
      return;
    }
    geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!Number.isFinite(coords?.latitude) || !Number.isFinite(coords?.longitude)) {
          reject(new Error('The browser did not return usable coordinates. Enter them manually.'));
          return;
        }
        resolve({ lat: coords.latitude, lng: coords.longitude });
      },
      (error) => {
        const message = error?.code === 1
          ? 'Location permission was declined. You can enter coordinates manually.'
          : 'Could not get your location. Check browser permission or enter coordinates manually.';
        reject(new Error(message));
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 },
    );
  });
}
