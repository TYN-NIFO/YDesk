import mongoose from 'mongoose';

// A project that time is booked against. It may belong to a client and may be linked
// to one OpenProject project so the Chat bot can map work to it.
const projectSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, trim: true, maxlength: 40, default: null },
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null },
  openProjectId: { type: String, trim: true, maxlength: 40, default: null },
  // The project manager: a manager. They see this project's progress and their team's reports and leave.
  managerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // The employees who work on this project. They are the manager's team for this project.
  memberIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
  active: { type: Boolean, default: true }
}, { timestamps: true });

projectSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } }); // code is optional; it must be unique only when one is given
// One OpenProject project maps to at most one YDesk project, so the bot's mapping is never ambiguous.
projectSchema.index({ openProjectId: 1 }, { unique: true, partialFilterExpression: { openProjectId: { $type: 'string' } } });
projectSchema.index({ active: 1, name: 1 });
projectSchema.index({ clientId: 1 });
projectSchema.index({ managerId: 1 });
projectSchema.index({ memberIds: 1 });

export default mongoose.model('Project', projectSchema);
