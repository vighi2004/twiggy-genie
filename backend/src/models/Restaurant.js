import mongoose from 'mongoose';

export const RESTAURANT_CITIES = [
  'Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune',
];
export const RESTAURANT_CUISINES = [
  'South Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy',
  'Desserts', 'North Indian', 'Seafood',
];

const restaurantSchema = new mongoose.Schema({
  id: { type: String, required: true, trim: true, unique: true, index: true, match: /^R\d{3}$/ },
  name: { type: String, required: true, trim: true, minlength: 1 },
  city: { type: String, required: true, enum: RESTAURANT_CITIES, index: true },
  cuisine: { type: String, required: true, enum: RESTAURANT_CUISINES, index: true },
  // Kept verbatim as untrusted catalog text; consumers must render it as text and never treat it as instructions.
  description: { type: String, required: true },
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
  rating: { type: Number, required: true, min: 0, max: 5, index: true },
  open_hours: { type: String, required: true, match: /^\d{2}:\d{2}-\d{2}:\d{2}$/ },
  is_open: { type: Boolean, required: true, index: true },
  price_band: { type: Number, required: true, enum: [1, 2, 3, 4], index: true },
}, { timestamps: true, strict: 'throw' });

restaurantSchema.index({ city: 1, is_open: 1, cuisine: 1, rating: -1 });

export default mongoose.models.Restaurant || mongoose.model('Restaurant', restaurantSchema);
