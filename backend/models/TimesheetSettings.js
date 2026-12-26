import mongoose from 'mongoose';

// One record holding the timesheet rules an administrator can change.
const timesheetSettingsSchema = new mongoose.Schema({
  key: { type: String, default: 'default', unique: true },
  expectedDailyHours: { type: Number, min: 1, max: 24, default: 8 },
  workingDays: { type: [{ type: Number, min: 0, max: 6 }], default: [1, 2, 3, 4, 5, 6] }, // 0 is Sunday
  // null means "use TIMESHEET_EDIT_WINDOW_DAYS", as before this screen existed.
  editWindowDays: { type: Number, min: 0, max: 60, default: null },
  reminderEnabled: { type: Boolean, default: true },
  reminderTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: '18:30' }, // India time
  // Days before this never count as missing, so the days before go-live are not held against anyone.
  trackingFrom: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
  // Roles that are not expected to fill in a timesheet.
  exemptRoles: { type: [String], default: ['hr'] }, // former executives are HR now and were exempt before
  // Off: hours count as soon as they are logged. On: people submit each week and an approver decides on it.
  weeklyApproval: { type: Boolean, default: false },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
}, { timestamps: true });

export default mongoose.model('TimesheetSettings', timesheetSettingsSchema);
