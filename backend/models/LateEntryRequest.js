import mongoose from 'mongoose';

// A request to add or change entries on a day that is older than the edit limit.
const lateEntryRequestSchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  status: { type: String, enum: ['pending', 'approved', 'refused'], required: true, default: 'pending' },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  decidedAt: { type: Date, default: null },
  comment: { type: String, trim: true, maxlength: 500, default: '' },
  // An approved day stays open until this moment.
  openUntil: { type: Date, default: null }
}, { timestamps: true });

// Only one request can be waiting for the same person and day.
lateEntryRequestSchema.index({ employeeId: 1, date: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
lateEntryRequestSchema.index({ employeeId: 1, date: 1, status: 1, openUntil: 1 });
lateEntryRequestSchema.index({ status: 1, createdAt: 1 });

export default mongoose.model('LateEntryRequest', lateEntryRequestSchema);
