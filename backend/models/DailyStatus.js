import mongoose from 'mongoose';

// What someone plans next and what is blocking them, for one India calendar day.
// "What I did" is never stored here: it always comes from that day's timesheet entries.
const dailyStatusSchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  next: { type: String, trim: true, maxlength: 1000, default: '' },
  blocker: { type: String, trim: true, maxlength: 1000, default: '' },
  // Optional: the project the blocker is about, so projects at risk can be found.
  blockerProjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', default: null },
  blockerResolvedAt: { type: Date, default: null },
  blockerResolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
}, { timestamps: true });

dailyStatusSchema.index({ employeeId: 1, date: 1 }, { unique: true });
dailyStatusSchema.index({ blockerResolvedAt: 1, date: -1 });

export default mongoose.model('DailyStatus', dailyStatusSchema);
