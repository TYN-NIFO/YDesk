import mongoose from 'mongoose';

// Who may log time on a project. A project with no record here is open to everyone,
// so existing projects keep working until an administrator limits them.
const projectAssignmentSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, unique: true },
  memberIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

projectAssignmentSchema.index({ memberIds: 1 });

export default mongoose.model('ProjectAssignment', projectAssignmentSchema);
