import mongoose from 'mongoose';

// A week (Monday to Sunday) that was sent for approval. A week with no record here is simply still open.
const timesheetWeekSchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  weekStart: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  status: { type: String, enum: ['submitted', 'approved', 'returned'], required: true, default: 'submitted' },
  submittedAt: { type: Date, required: true },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  decidedAt: { type: Date, default: null },
  comment: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: true });

timesheetWeekSchema.index({ employeeId: 1, weekStart: 1 }, { unique: true });
timesheetWeekSchema.index({ status: 1, weekStart: 1 });

export default mongoose.model('TimesheetWeek', timesheetWeekSchema);
