import mongoose from 'mongoose';

// A client the company works for (or an internal bucket such as "TYN-Internal").
// Clients are deactivated, never deleted, so old timesheet entries keep their name.
const clientSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, trim: true, maxlength: 40, default: null },
  active: { type: Boolean, default: true }
}, { timestamps: true });

clientSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } }); // code is optional; it must be unique only when one is given
clientSchema.index({ active: 1, name: 1 });

export default mongoose.model('Client', clientSchema);
