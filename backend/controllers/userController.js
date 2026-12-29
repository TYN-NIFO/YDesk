import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { validationResult } from 'express-validator';
import { revokeSessions } from '../services/sessionService.js';
import { hasRole, normalizeRoles } from '../lib/roles.js';

// The roles sent with a request: a list (`roles`) or one older-style `role`. Valid ones only, `employee` always included.
const requestedRoles = (body) => normalizeRoles(Array.isArray(body.roles) ? body.roles : body.role !== undefined ? [body.role] : []);

// Create audit log entry: who (the signed-in person), what, when (timestamps) and from where (IP address and browser).
const createAuditLog = async (req, action, resource, details = {}) => {
  try {
    await AuditLog.create({
      userId: req.user._id,
      action,
      resource,
      resourceId: details.targetUserId,
      details,
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
  } catch (error) {
    console.error('Audit log creation failed:', error);
  }
};

// HR runs people (BRD FR-91 to FR-95) but the administrator role stays with Admin: HR cannot give it, take it away,
// or change an administrator's account. Nobody changes their own role.
const adminOnly = (res) => res.status(403).json({ error: 'Access denied: only an administrator can give the administrator role or change an administrator account' });
const touchesAdmin = (req, ...roleLists) => !hasRole(req.user, 'admin') && roleLists.some(list => list?.includes('admin'));
const sameRoles = (a = [], b = []) => a.length === b.length && a.every(role => b.includes(role));

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PRIVATE_FIELDS = '-passwordHash -resetPasswordToken -resetPasswordExpires -tokenVersion';
// Two requests for the same email can both pass the findOne check; the unique index stops the second.
const isDuplicateEmail = error => error?.code === 11000;
// Never echo a submitted password back in a validation error.
const withoutValues = errors => errors.array().map(({ value, ...error }) => error);

// Get all users (with filters)
const getUsers = async (req, res) => {
  try {
    const { role, status, department } = req.query;
    const filter = {};

    // A person is listed under every role they hold.
    if (role) filter.roles = role;
    if (status !== undefined) filter.isActive = status === 'active';
    if (typeof department === 'string' && department) filter.department = new RegExp(escapeRegex(department), 'i');

    const users = await User.find(filter)
      .select(PRIVATE_FIELDS)
      .populate('assignedSupervisor1', 'name email')
      .populate('assignedSupervisor2', 'name email')
      .sort({ createdAt: -1 });

    res.json(users);
  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
};

// Get user by ID
const getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select(PRIVATE_FIELDS)
      .populate('assignedSupervisor1', 'name email')
      .populate('assignedSupervisor2', 'name email');

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json(user);
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Failed to fetch user' });
  }
};

// Create user (admin only)
const createUser = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: withoutValues(errors) });
    }

    const {
      name,
      email,
      password,
      supervisorLevel,
      department,
      assignedSupervisor1,
      assignedSupervisor2
    } = req.body;

    // The roles to give: a list (`roles`), or one legacy `role`. `employee` is always included.
    const roles = requestedRoles(req.body);
    if (!roles.length) return res.status(400).json({ error: 'At least one valid role is required' });
    if (touchesAdmin(req, roles)) return adminOnly(res);

    // Check if email already exists
    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ error: 'Email already exists' });
    }

    // Validate manager assignments
    if (assignedSupervisor1 || assignedSupervisor2) {
      const managers = await User.find({
        _id: { $in: [assignedSupervisor1, assignedSupervisor2].filter(Boolean) },
        roles: 'manager'
      });

      if (managers.length !== [assignedSupervisor1, assignedSupervisor2].filter(Boolean).length) {
        return res.status(400).json({ error: 'Invalid manager assignment' });
      }
    }

    // Create user
    const user = new User({
      name,
      email: email.toLowerCase(),
      password, // Will be hashed by virtual
      roles,
      supervisorLevel: roles.includes('manager') ? supervisorLevel : null,
      department,
      assignedSupervisor1,
      assignedSupervisor2,
      createdBy: req.user._id
    });

    await user.save();

    // Create audit log
    await createAuditLog(req, 'CREATE_USER', 'USER', {
      targetUserId: user._id,
      userDetails: { name, email, roles },
      rolesBefore: [],
      rolesAfter: roles
    });

    res.status(201).json(user.toPublicJSON());
  } catch (error) {
    if (isDuplicateEmail(error)) return res.status(409).json({ error: 'Email already exists' });
    console.error('Create user error:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
};

// Update user
const updateUser = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      name,
      email,
      supervisorLevel,
      department,
      assignedSupervisor1,
      assignedSupervisor2
    } = req.body;

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Check if email is being changed and if it already exists
    if (email && email.toLowerCase() !== user.email) {
      const existingUser = await User.findOne({ email: email.toLowerCase() });
      if (existingUser) {
        return res.status(400).json({ error: 'Email already exists' });
      }
    }

    // The roles to give: a list (`roles`), or one legacy `role`. Left as they are when neither is sent.
    const sentRoles = requestedRoles(req.body);
    const roles = sentRoles.length ? sentRoles : user.roles;
    if ((req.body.roles !== undefined || req.body.role !== undefined) && !sentRoles.length) {
      return res.status(400).json({ error: 'At least one valid role is required' });
    }
    if (touchesAdmin(req, roles, user.roles)) return adminOnly(res);
    // Nobody can change their own roles. For an administrator that also means the system is never left without one by accident.
    if (String(user._id) === String(req.user._id) && !sameRoles(user.roles, roles)) {
      return res.status(400).json({ error: user.roles.includes('admin') && !roles.includes('admin') ? 'You cannot remove your own administrator role' : 'You cannot change your own role. Ask another HR person or an administrator.' });
    }

    // Validate manager assignments
    if (assignedSupervisor1 || assignedSupervisor2) {
      const managers = await User.find({
        _id: { $in: [assignedSupervisor1, assignedSupervisor2].filter(Boolean) },
        roles: 'manager'
      });

      if (managers.length !== [assignedSupervisor1, assignedSupervisor2].filter(Boolean).length) {
        return res.status(400).json({ error: 'Invalid manager assignment' });
      }
    }

    // Update user
    const updateData = {
      name: name || user.name,
      email: email ? email.toLowerCase() : user.email,
      roles,
      supervisorLevel: roles.includes('manager') ? supervisorLevel : null,
      department: department || user.department,
      assignedSupervisor1,
      assignedSupervisor2
    };

    // What the account looked like before, so the audit line shows the roles (and other fields) before and after.
    const before = {
      name: user.name,
      email: user.email,
      roles: [...(user.roles || [])],
      supervisorLevel: user.supervisorLevel ?? null,
      department: user.department
    };

    Object.assign(user, updateData);
    await user.save();

    // Create audit log
    await createAuditLog(req, 'UPDATE_USER', 'USER', {
      targetUserId: user._id,
      changes: updateData,
      before,
      rolesBefore: before.roles,
      rolesAfter: [...user.roles]
    });

    res.json(user.toPublicJSON());
  } catch (error) {
    if (isDuplicateEmail(error)) return res.status(409).json({ error: 'Email already exists' });
    console.error('Update user error:', error);
    res.status(500).json({ error: 'Failed to update user' });
  }
};

// Deactivate user
const deactivateUser = async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ error: 'You cannot deactivate your own account' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (touchesAdmin(req, user.roles)) return adminOnly(res);

    user.isActive = false;
    await user.save();
    await revokeSessions(user._id);

    // Create audit log
    await createAuditLog(req, 'DEACTIVATE_USER', 'USER', {
      targetUserId: user._id,
      userDetails: { name: user.name, email: user.email }
    });

    res.json({ message: 'User deactivated successfully' });
  } catch (error) {
    console.error('Deactivate user error:', error);
    res.status(500).json({ error: 'Failed to deactivate user' });
  }
};

// Activate a deactivated person again, so they can sign in. Their past entries, leave and claims never went away.
const activateUser = async (req, res) => {
  try {
    // A deactivated account cannot sign in, so it can never be the caller; refuse the request on one's own account outright.
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ error: 'You cannot activate your own account' });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (touchesAdmin(req, user.roles)) return adminOnly(res);
    if (user.isActive) return res.json({ message: 'User is already active' });

    user.isActive = true;
    await user.save();

    await createAuditLog(req, 'ACTIVATE_USER', 'USER', {
      targetUserId: user._id,
      userDetails: { name: user.name, email: user.email }
    });

    res.json({ message: 'User activated successfully' });
  } catch (error) {
    console.error('Activate user error:', error);
    res.status(500).json({ error: 'Failed to activate user' });
  }
};

// Reset password
const resetPassword = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: withoutValues(errors) });
    }

    const { password } = req.body;
    
    if (!password) {
      return res.status(400).json({ error: 'New password is required' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    user.password = password; // Will be hashed by virtual
    await user.save();
    await revokeSessions(user._id);

    // Create audit log
    await createAuditLog(req, 'RESET_PASSWORD', 'USER', {
      targetUserId: user._id,
      userDetails: { name: user.name, email: user.email }
    });

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
};

// Get managers for assignment
const getSupervisors = async (req, res) => {
  try {
    const managers = await User.find({
      roles: 'manager',
      isActive: true
    })
    .select('name email supervisorLevel department')
    .sort({ name: 1 });

    res.json(managers);
  } catch (error) {
    console.error('Get managers error:', error);
    res.status(500).json({ error: 'Failed to fetch managers' });
  }
};

// Get employee names for filtering
const getEmployeeNames = async (req, res) => {
  try {
    const employees = await User.find(
      { 
        isActive: true,
        roles: 'employee'
      },
      { 
        _id: 1, 
        name: 1, 
        email: 1, 
        department: 1,
        roles: 1
      }
    ).sort({ name: 1 });

    res.json({
      success: true,
      data: employees.map(emp => ({
        id: emp._id,
        name: emp.name,
        email: emp.email,
        department: emp.department,
        role: emp.role,
        roles: emp.roles
      }))
    });
  } catch (error) {
    console.error('Error fetching employee names:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch employee names'
    });
  }
};

// Delete user (permanently)
const deleteUser = async (req, res) => {
  try {
    const userId = req.params.id;
    
    // Prevent self-deletion
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ error: 'You cannot delete your own account' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Check for associated claims
    const Claim = (await import('../models/Claim.js')).default;
    const claimCount = await Claim.countDocuments({ 
      $or: [{ employeeId: userId }, { createdBy: userId }] 
    });
    
    if (claimCount > 0) {
      return res.status(400).json({ 
        error: `Cannot delete user. They have ${claimCount} associated claim records. Please deactivate them instead.` 
      });
    }

    // Check for associated leaves
    const Leave = (await import('../models/Leave.js')).default;
    const leaveCount = await Leave.countDocuments({ 
      $or: [{ employeeId: userId }, { createdBy: userId }] 
    });

    if (leaveCount > 0) {
      return res.status(400).json({ 
        error: `Cannot delete user. They have ${leaveCount} associated leave records. Please deactivate them instead.` 
      });
    }

    const Grievance = (await import('../models/Grievance.js')).default;
    const grievanceCount = await Grievance.countDocuments({
      $or: [{ employeeId: userId }, { 'statusHistory.changedBy': userId }]
    });
    if (grievanceCount > 0) {
      return res.status(400).json({ error: 'This user has grievance records. Deactivate them instead.' });
    }

    await revokeSessions(userId);

    // Delete associated RefreshTokens
    const RefreshToken = (await import('../models/RefreshToken.js')).default;
    await RefreshToken.deleteMany({ userId });

    // Delete the user
    await User.findByIdAndDelete(userId);

    // Create audit log
    await createAuditLog(req, 'DELETE_USER', 'USER', {
      targetUserId: userId,
      userDetails: { name: user.name, email: user.email }
    });

    res.json({ message: 'User deleted permanently' });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
};

export {
  getUsers,
  getUserById,
  createUser,
  updateUser,
  deactivateUser,
  activateUser,
  deleteUser,
  resetPassword,
  getSupervisors,
  getEmployeeNames
};
