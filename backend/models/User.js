import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { ROLES, primaryRole, normalizeRoles } from '../lib/roles.js';

const userSchema = new mongoose.Schema({
  // Basic identity fields
  firstName: {
    type: String,
    trim: true,
    default: ''
  },
  lastName: {
    type: String,
    trim: true,
    default: ''
  },
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  passwordHash: {
    type: String,
    required: true
  },
  // One account, several roles. `employee` is always one of them (see the pre-validate hook below), so a Manager,
  // HR, Finance or Admin user can also log their own time, leave and expenses. An empty list means the account has
  // no current role (an old retired role) and cannot sign in.
  roles: {
    type: [{ type: String, enum: ROLES }],
    default: ['employee']
  },
  supervisorLevel: {
    type: Number,
    min: 1,
    max: 2,
    default: null
  },
  isActive: {
    type: Boolean,
    default: true
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  assignedSupervisor1: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  assignedSupervisor2: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  tokenVersion: { type: Number, default: 0 },
  // Set when this account was merged into another one (the person's main account). It stays for the record and cannot sign in.
  mergedInto: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  lastLoginAt: {
    type: Date
  },
  department: {
    type: String,
    trim: true
  },
  companyName: {
    type: String,
    trim: true,
    default: ''
  },
  companyUrl: {
    type: String,
    trim: true,
    default: ''
  },
  avatarUrl: {
    type: String,
    trim: true,
    default: ''
  },
  // Grievance access: handlers see and act on every grievance, summary users
  // see aggregate counts only. Set by an admin, never by the user.
  grievanceAccess: {
    type: String,
    enum: ['handler', 'summary', null],
    default: null
  },
  // Administrative delivery override; changing it does not change login identity.
  weeklySummaryEmail: {
    type: String,
    trim: true,
    lowercase: true,
    default: '',
    maxlength: 254,
    validate: {
      validator: value => !value || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value),
      message: 'A valid weekly summary email is required'
    }
  },
  googleSubject: { type: String, minlength: 1, maxlength: 255, unique: true, sparse: true, select: false },
  // An administrator can map an approved Workspace address to this existing login.
  googleLoginEmail: { type: String, trim: true, lowercase: true, maxlength: 254, match: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/, sparse: true, unique: true },
  // Password reset fields
  resetPasswordToken: {
    type: String
  },
  resetPasswordExpires: {
    type: Date
  }
}, {
  timestamps: true
});

// Index for efficient queries
userSchema.index({ roles: 1, isActive: 1 });
userSchema.index({ assignedSupervisor1: 1 });
userSchema.index({ assignedSupervisor2: 1 });
userSchema.index({ resetPasswordToken: 1 });

// `employee` is always included when the account has any role. An empty list stays empty (a retired role).
userSchema.pre('validate', function (next) {
  // Only adds `employee` and removes duplicates. A value that is not a role is left for the enum check to reject.
  if (this.roles?.length) {
    const list = [...new Set(this.roles)];
    this.roles = list.includes('employee') ? list : ['employee', ...list];
  }
  next();
});

// `role` is the one label to show for a person (their highest role). Setting it gives the account that role plus
// `employee`, so older code and API clients that send a single role keep working. The checks use `roles`.
userSchema.virtual('role')
  .get(function () { return primaryRole(this); })
  .set(function (value) { this.roles = normalizeRoles(value); });

// Virtual for password (not stored)
userSchema.virtual('password').set(function(password) {
  this.passwordHash = bcrypt.hashSync(password, 12);
});

// Method to check password
userSchema.methods.checkPassword = function(password) {
  return bcrypt.compareSync(password, this.passwordHash);
};

// Method to get public profile
userSchema.methods.toPublicJSON = function() {
  const user = this.toObject({ virtuals: true });
  delete user.id;
  delete user.passwordHash;
  delete user.resetPasswordToken;
  delete user.resetPasswordExpires;
  delete user.tokenVersion;
  delete user.googleSubject;
  return user;
};

export default mongoose.model('User', userSchema);
