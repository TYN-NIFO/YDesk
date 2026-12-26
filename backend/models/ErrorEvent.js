import mongoose from 'mongoose';

// One row each time a coded error is shown to a person. It holds no work descriptions or free text (BRD FR-105):
// only the code, who, when, and which route it came from.
const errorEventSchema = new mongoose.Schema({
  code: { type: String, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  status: { type: Number, required: true },
  method: { type: String, required: true },
  path: { type: String, required: true, maxlength: 200 }
}, { timestamps: { createdAt: true, updatedAt: false } });

errorEventSchema.index({ createdAt: -1 });
errorEventSchema.index({ code: 1, createdAt: -1 });
// Keep about 18 months, enough for the weekly trend.
errorEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 550 });

export default mongoose.model('ErrorEvent', errorEventSchema);
