import mongoose from 'mongoose';

const groupConfirmationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true, index: true, minlength: 40, maxlength: 128, immutable: true },
  groupId: { type: mongoose.Schema.Types.ObjectId, ref: 'GroupOrder', required: true, index: true, immutable: true },
  hostUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  groupVersion: { type: Number, required: true, min: 0, validate: Number.isInteger, immutable: true },
  profileVersion: { type: Number, required: true, min: 0, validate: Number.isInteger, immutable: true },
  snapshotHash: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  expiresAt: { type: Date, required: true, index: true, immutable: true },
  primaryApprovedAt: { type: Date, default: null },
  highValue: { type: Boolean, required: true },
  highValueApprovedAt: { type: Date, default: null },
  consumedAt: { type: Date, default: null },
}, { timestamps: true, strict: 'throw' });

export default mongoose.models.GroupConfirmation || mongoose.model('GroupConfirmation', groupConfirmationSchema);
