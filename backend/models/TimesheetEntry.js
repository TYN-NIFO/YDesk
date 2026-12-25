import mongoose from 'mongoose';

// One line of time: who, which day, which project and activity, how many hours, what was done.
// `date` is an India (Asia/Kolkata) calendar day written as YYYY-MM-DD, so it never shifts with timezones.
const timesheetEntrySchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  activityId: { type: mongoose.Schema.Types.ObjectId, ref: 'Activity', required: true },
  // Optional OpenProject task number. Empty string (not null) so it can be part of the unique key.
  taskRef: { type: String, trim: true, maxlength: 40, default: '' },
  hours: { type: Number, required: true, min: 0.01, max: 24 },
  description: { type: String, required: true, trim: true, maxlength: 1000 },
  source: { type: String, enum: ['web', 'bot', 'import'], required: true, default: 'web' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Goes up by one on every change. Edits must send the version they read, so two writers
  // (the web app and the Chat bot) can never silently overwrite each other.
  version: { type: Number, default: 1 }
}, { timestamps: true });

// The entry key: the same employee, day, project, activity and task is always one entry (BRD FR-23).
// It also serves the employee + day lookups.
timesheetEntrySchema.index({ employeeId: 1, date: 1, projectId: 1, activityId: 1, taskRef: 1 }, { unique: true });
timesheetEntrySchema.index({ projectId: 1, date: 1 });

export default mongoose.model('TimesheetEntry', timesheetEntrySchema);
