import mongoose from 'mongoose';

// The kind of work done inside a project (development, testing, meeting...).
// An activity with no project is shared: it can be picked on every project.
const activitySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, trim: true, maxlength: 40, default: null },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', default: null },
  active: { type: Boolean, default: true }
}, { timestamps: true });

activitySchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } }); // code is optional; it must be unique only when one is given
activitySchema.index({ active: 1, name: 1 });
activitySchema.index({ projectId: 1 });

export default mongoose.model('Activity', activitySchema);
