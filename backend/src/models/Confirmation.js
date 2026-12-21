import mongoose from 'mongoose';

const itemSchema = new mongoose.Schema({
  dishId: { type: String, required: true, match: /^D\d{4}$/ },
  name: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger },
  unitPricePaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  lineTotalPaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  allergens: [{ type: String }],
  diet: { type: String, enum: ['veg', 'egg', 'nonveg'], required: true },
  jainFriendly: { type: Boolean, required: true },
  prepMinutes: { type: Number, required: true, min: 1, validate: Number.isInteger },
}, { _id: false, strict: 'throw' });

const addressSchema = new mongoose.Schema({
  addressId: { type: mongoose.Schema.Types.ObjectId, required: true },
  line: { type: String, required: true }, city: { type: String, required: true },
  lat: { type: Number, required: true }, lng: { type: Number, required: true },
}, { _id: false, strict: 'throw' });

const snapshotSchema = new mongoose.Schema({
  restaurantId: { type: String, required: true, match: /^R\d{3}$/ },
  restaurantName: { type: String, required: true },
  items: { type: [itemSchema], required: true },
  address: { type: addressSchema, required: true },
  totalPaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  etaMinutes: { type: Number, required: true, min: 1, validate: Number.isInteger },
}, { _id: false, strict: 'throw' });

const confirmationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true, index: true, minlength: 32, maxlength: 128, immutable: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  cartId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cart', required: true, immutable: true },
  cartVersion: { type: Number, required: true, min: 0, validate: Number.isInteger, immutable: true },
  profileVersion: { type: Number, required: true, min: 0, validate: Number.isInteger, immutable: true },
  snapshotHash: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  snapshot: { type: snapshotSchema, required: true, immutable: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 }, immutable: true },
  consumedAt: { type: Date, default: null },
  highValue: { type: Boolean, required: true },
  highValueApprovalRequired: { type: Boolean, required: true },
  highValueApprovedAt: { type: Date, default: null },
}, { timestamps: true, strict: 'throw' });

export default mongoose.models.Confirmation || mongoose.model('Confirmation', confirmationSchema);
