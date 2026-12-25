import mongoose from 'mongoose';

const itemSchema = new mongoose.Schema({
  dishId: { type: String, required: true, match: /^D\d{4}$/ },
  name: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger },
  unitPricePaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  lineTotalPaise: { type: Number, required: true, min: 1, validate: Number.isInteger },
  allergens: [{ type: String }], diet: { type: String, enum: ['veg', 'egg', 'nonveg'], required: true },
  jainFriendly: { type: Boolean, required: true },
}, { _id: false, strict: 'throw' });
const addressSchema = new mongoose.Schema({
  addressId: { type: mongoose.Schema.Types.ObjectId, required: true }, line: { type: String, required: true },
  city: { type: String, required: true }, lat: { type: Number, required: true }, lng: { type: Number, required: true },
}, { _id: false, strict: 'throw' });
export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
const historySchema = new mongoose.Schema({ status: { type: String, enum: ORDER_STATUSES, required: true }, at: { type: Date, required: true }, }, { _id: false, strict: 'throw' });
const scheduleSchema = new mongoose.Schema({
  acceptedAt: { type: Date, required: true }, preparingAt: { type: Date, required: true },
  outForDeliveryAt: { type: Date, required: true }, deliveredAt: { type: Date, required: true },
}, { _id: false, strict: 'throw', immutable: true });

const orderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  groupOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'GroupOrder', default: null, index: true, immutable: true },
  confirmationId: { type: String, required: true, unique: true, index: true, immutable: true },
  restaurantId: { type: String, required: true, match: /^R\d{3}$/, immutable: true }, restaurantName: { type: String, required: true, immutable: true },
  items: { type: [itemSchema], required: true, immutable: true, validate: (items) => items.length > 0 },
  address: { type: addressSchema, required: true, immutable: true }, totalPaise: { type: Number, required: true, min: 1, validate: Number.isInteger, immutable: true },
  etaMinutes: { type: Number, required: true, min: 1, validate: Number.isInteger, immutable: true },
  estimatedDeliveryAt: { type: Date, required: true, immutable: true }, status: { type: String, enum: ORDER_STATUSES, required: true, default: 'PLACED' },
  statusSchedule: { type: scheduleSchema, required: true, immutable: true },
  statusHistory: { type: [historySchema], required: true, default: [] }, placedAt: { type: Date, required: true, immutable: true }, cancelledAt: { type: Date, default: null },
}, { timestamps: true, strict: 'throw' });
orderSchema.index({ userId: 1, createdAt: -1 });
export default mongoose.models.Order || mongoose.model('Order', orderSchema);
