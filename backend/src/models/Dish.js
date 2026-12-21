import mongoose from 'mongoose';

export const DISH_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish'];

const dishSchema = new mongoose.Schema({
  id: { type: String, required: true, trim: true, unique: true, index: true, match: /^D\d{4}$/ },
  restaurant_id: {
    type: String, required: true, ref: 'Restaurant', index: true,
    match: /^R\d{3}$/,
  },
  name: { type: String, required: true, trim: true, minlength: 1 },
  veg_type: { type: String, required: true, enum: ['veg', 'egg', 'nonveg'], index: true },
  jain_friendly: { type: Boolean, required: true, index: true },
  spice_level: { type: Number, required: true, min: 0, max: 5, validate: Number.isInteger },
  allergens: [{ type: String, enum: DISH_ALLERGENS }],
  price: { type: Number, required: true, min: 1, validate: Number.isInteger, index: true },
  prep_minutes: { type: Number, required: true, min: 1, validate: Number.isInteger },
  rating: { type: Number, required: true, min: 0, max: 5, index: true },
}, { timestamps: true, strict: 'throw' });

// Supports menu lookup and common dietary/price filtering within one restaurant.
dishSchema.index({ restaurant_id: 1, veg_type: 1, jain_friendly: 1, price: 1 });
dishSchema.index({ restaurant_id: 1, rating: -1 });

export default mongoose.models.Dish || mongoose.model('Dish', dishSchema);
