import mongoose from 'mongoose';

export const USER_DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const USER_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish'];
export const USER_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];

const addressSchema = new mongoose.Schema({
  label: { type: String, trim: true, maxlength: 40 },
  line: { type: String, required: true, trim: true, minlength: 3, maxlength: 200 },
  city: { type: String, required: true, enum: USER_CITIES },
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
  locationSource: { type: String, enum: ['user', 'city_default'], default: 'user', required: true },
}, { _id: true, strict: 'throw' });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
  email: {
    type: String, required: true, unique: true, index: true, lowercase: true,
    trim: true, maxlength: 254, match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
  passwordHash: { type: String, required: true, select: false },
  dietaryPreference: { type: String, required: true, enum: USER_DIETS, default: 'veg' },
  allergens: [{ type: String, enum: USER_ALLERGENS }],
  city: { type: String, required: true, enum: USER_CITIES },
  deliveryAddresses: { type: [addressSchema], default: [] },
  defaultAddressId: { type: mongoose.Schema.Types.ObjectId, default: null },
  defaultBudget: { type: Number, required: true, min: 1, max: 100000, default: 500 },
  profileVersion: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  accountType: { type: String, enum: ['normal', 'eval'], default: 'normal', required: true, index: true },
}, { timestamps: true, strict: 'throw' });

userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  },
});

export default mongoose.models.User || mongoose.model('User', userSchema);
