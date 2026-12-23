import mongoose from 'mongoose';

const cartItemSchema = new mongoose.Schema({
  dishId: { type: String, required: true, match: /^D\d{4}$/ },
  quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger },
}, { _id: false, strict: 'throw' });

const cartSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  restaurantId: { type: String, default: null, match: /^R\d{3}$/ },
  items: { type: [cartItemSchema], default: [] },
  version: { type: Number, required: true, default: 0, min: 0, validate: Number.isInteger },
  mutationIds: { type: [String], default: [] },
}, { timestamps: true, strict: 'throw' });

export default mongoose.models.Cart || mongoose.model('Cart', cartSchema);
