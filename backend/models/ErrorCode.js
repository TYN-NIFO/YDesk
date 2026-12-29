import mongoose from 'mongoose';

// One row for each error code the person can see (BRD 5.8). A code keeps its meaning: HR changes the message and help text,
// or retires the code, but never the code itself or what it is for.
const errorCodeSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z]{1,5}-\d{3}$/ },
  area: { type: String, required: true, trim: true },
  title: { type: String, required: true, trim: true, maxlength: 200 }, // when it happens
  message: { type: String, required: true, trim: true, minlength: 3, maxlength: 300 }, // what the person reads
  helpText: { type: String, trim: true, maxlength: 600, default: '' },
  whoActs: { type: String, trim: true, maxlength: 100, default: '' },
  active: { type: Boolean, default: true }, // false = retired: no new errors use it, old events keep it
  builtIn: { type: Boolean, default: false }, // part of the starting list
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

export default mongoose.model('ErrorCode', errorCodeSchema);
