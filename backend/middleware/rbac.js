import mongoose from 'mongoose';

import { hasRole } from '../lib/roles.js';
import { teamIdsOf } from '../services/teams.js';

// A person passes when ANY of their roles is in the allowed list (an account holds several roles).
const rbac = (allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!hasRole(req.user, allowedRoles)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    next();
  };
};

// Specific role checkers
const requireAdmin = rbac(['admin']);
const requireHR = rbac(['hr', 'admin']);
const requireSupervisor = rbac(['manager', 'admin']);
const requireFinanceManager = rbac(['finance_manager', 'admin']);
const requireEmployee = rbac(['employee', 'manager', 'hr', 'finance_manager', 'admin']);

// Nobody decides their own request. Use this wherever a request is approved, rejected or paid.
const isOwnRequest = (ownerId, user) => !!ownerId && String(ownerId?._id || ownerId) === String(user?._id);

// The employees whose claims this person may see: everyone's (null), or their own plus, for a manager, their team's.
// The team is the same one leave and timesheets use (services/teams.js).
const claimOwnerIds = async (user) => {
  if (hasRole(user, 'admin', 'finance_manager')) return null;
  const ids = [user._id];
  if (hasRole(user, 'manager')) ids.push(...await teamIdsOf(user));
  return ids;
};

// Row-level security for claims
const canAccessClaim = async (req, res, next) => {
  const claimId = req.params.id;
  const user = req.user;
  if (!mongoose.isValidObjectId(claimId)) return res.status(404).json({ error: 'Claim not found' });

  try {
    const Claim = (await import('../models/Claim.js')).default;
    const claim = await Claim.findById(claimId);

    if (!claim) {
      return res.status(404).json({ error: 'Claim not found' });
    }

    // Admin and finance manager can access all claims for complete oversight
    if (hasRole(user, 'admin', 'finance_manager')) {
      req.claim = claim;
      return next();
    }

    // Everyone can access their own claims
    if (isOwnRequest(claim.employeeId, user)) {
      req.claim = claim;
      return next();
    }

    // A manager can access the claims of their team
    if (hasRole(user, 'manager')) {
      const team = (await teamIdsOf(user)).map(String);
      if (team.includes(String(claim.employeeId))) {
        req.claim = claim;
        return next();
      }
    }

    return res.status(403).json({ error: 'Access denied to this claim' });
  } catch (error) {
    console.error('Error in canAccessClaim:', error);
    res.status(500).json({ error: 'Error checking claim access' });
  }
};

// Row-level security for users
const canAccessUser = async (req, res, next) => {
  const targetUserId = req.params.id;
  const user = req.user;

  // Admin and HR can access all users
  if (hasRole(user, 'admin', 'hr')) {
    return next();
  }

  // Users can only access their own profile
  if (targetUserId === user._id.toString()) {
    return next();
  }

  return res.status(403).json({ error: 'Access denied to this user' });
};

export {
  rbac,
  requireAdmin,
  requireHR,
  requireSupervisor,
  requireFinanceManager,
  requireEmployee,
  isOwnRequest,
  claimOwnerIds,
  canAccessClaim,
  canAccessUser
};
