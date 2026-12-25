import mongoose from 'mongoose';

const contributionSchema = new mongoose.Schema({
  dishId: { type: String, required: true, match: /^D\d{4}$/ },
  quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger },
}, { _id: false, strict: 'throw' });

const memberSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  joinedAt: { type: Date, required: true },
  items: { type: [contributionSchema], default: [] },
}, { _id: false, strict: 'throw' });

const groupOrderSchema = new mongoose.Schema({
  hostUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  restaurantId: { type: String, required: true, match: /^R\d{3}$/, immutable: true },
  invitationHash: { type: String, required: true, unique: true, match: /^[a-f0-9]{64}$/, select: false },
  invitationExpiresAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, index: true },
  status: { type: String, enum: ['OPEN', 'PREVIEWED', 'PLACED', 'CANCELLED', 'EXPIRED'], required: true, default: 'OPEN' },
  version: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  confirmationId: { type: String, default: null },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
  members: { type: [memberSchema], required: true, validate: (members) => members.length > 0 && members.length <= 20 },
}, { timestamps: true, strict: 'throw' });

groupOrderSchema.index({ 'members.userId': 1, updatedAt: -1 });
export default mongoose.models.GroupOrder || mongoose.model('GroupOrder', groupOrderSchema);
