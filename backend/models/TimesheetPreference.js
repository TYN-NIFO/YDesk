import mongoose from 'mongoose';

// Projects someone has pinned for quick entry.
const timesheetPreferenceSchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  pins: [{
    _id: false,
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
    activityId: { type: mongoose.Schema.Types.ObjectId, ref: 'Activity', required: true }
  }]
}, { timestamps: true });

export default mongoose.model('TimesheetPreference', timesheetPreferenceSchema);
