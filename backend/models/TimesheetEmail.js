import mongoose from 'mongoose';

// One record per email, so a job that runs again (or twice at once) never emails anyone twice.
const timesheetEmailSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true }, // kind:day:user
  status: { type: String, enum: ['sending', 'sent', 'failed'], required: true, default: 'sending' },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 120 }
});

export default mongoose.model('TimesheetEmail', timesheetEmailSchema);
