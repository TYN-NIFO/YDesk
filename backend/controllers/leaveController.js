import mongoose from 'mongoose';
import { calendarDayStart, calendarPeriod, overlapQuery, indiaDayKey, leaveRangeProblem, parseDateInput } from '../services/leaveDates.js';
import Leave from '../models/Leave.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { createAuditLog } from './authController.js';
import { getNextLeaveSequence } from '../services/counterService.js';
import { teamIdsOf, unassignedIds } from '../services/teams.js';
import { hoursBeforeLeave } from '../services/leaveTimesheet.js';
import { hasRole } from '../lib/roles.js';

// Leave is approved in two steps. Step 1: the Manager of the person's team approves or rejects it. Step 2: the final
// approver (HR or an admin) approves it, and only then is it approved. A rejection at either step ends it.
// A person nobody manages skips step 1 and goes to the final approver. Nobody decides their own request: a manager's
// own leave goes to their own Manager, and an admin's or HR's own leave goes to another admin or HR.
// A person can hold several roles (for example employee and manager), so each role gives its own step.

// What a Manager may decide: requests from their team that no Manager has approved yet.
const managerScope = async (user) => ({
  status: 'submitted',
  'approval.managerApprovedAt': null,
  employeeId: { $in: (await teamIdsOf(user)).filter(id => String(id) !== String(user._id)) }
});

// What the final approver may decide: requests a Manager approved, and requests from people nobody manages.
// Requests still with the Manager are listed separately as "waiting" (waitingForManagerScope), read-only.
const finalScope = async (user) => ({
  status: 'submitted',
  employeeId: { $ne: user._id },
  $or: [{ 'approval.managerApprovedAt': { $ne: null } }, { employeeId: { $in: await unassignedIds() } }]
});

const isFinalApprover = (user) => hasRole(user, 'admin', 'hr');

// The query for the requests waiting for this person (null when they decide nobody's). Holding both roles gives both.
const pendingScope = async (user) => {
  const scopes = [];
  if (hasRole(user, 'manager')) scopes.push(await managerScope(user));
  if (isFinalApprover(user)) scopes.push(await finalScope(user));
  if (!scopes.length) return null;
  return scopes.length === 1 ? scopes[0] : { $or: scopes };
};

// What this person needs to decide requests, looked up once (not once per request).
const approverContext = async (user) => ({
  team: hasRole(user, 'manager') ? new Set((await teamIdsOf(user)).map(String)) : null,
  unassigned: isFinalApprover(user) ? new Set((await unassignedIds()).map(String)) : null
});

// Which step this person may decide on this request: 'manager', 'final', or null (they can only look at it).
const stepFor = (context, user, leave) => {
  if (leave.status !== 'submitted') return null;
  const employeeId = String(leave.employeeId?._id || leave.employeeId);
  if (employeeId === String(user._id)) return null;
  const managerDone = !!leave.approval?.managerApprovedAt;
  if (context.team && !managerDone && context.team.has(employeeId)) return 'manager';
  if (context.unassigned && (managerDone || context.unassigned.has(employeeId))) return 'final';
  return null;
};
const approvalStep = async (user, leave) => stepFor(await approverContext(user), user, leave);

const sameId = (a, b) => !!a && String(a._id || a) === String(b);

// A leave's reason is private: only its owner, an admin, the Manager of that person's team, and the person deciding
// it (or who decided it) see it. HR is a final approver, so HR sees a reason only on a request it is deciding or decided.
const canSeeReason = (context, user, leave) => {
  const employeeId = String(leave.employeeId?._id || leave.employeeId);
  return hasRole(user, 'admin')
    || employeeId === String(user._id)
    || !!context.team?.has(employeeId)
    || stepFor(context, user, leave) !== null
    || sameId(leave.approval?.approvedBy, user._id)
    || sameId(leave.approval?.managerApprovedBy, user._id);
};

// A final approver (HR or an admin) also sees requests still at the Manager step, so nothing is hidden from them;
// they cannot decide these until the Manager has.
// Someone who is also that person's Manager already has the request in their own list, so it is left out here.
const waitingForManagerScope = async (user) => ({
  status: 'submitted',
  'approval.managerApprovedAt': null,
  employeeId: {
    $ne: user._id,
    $nin: [...await unassignedIds(), ...(hasRole(user, 'manager') ? await teamIdsOf(user) : [])]
  }
});

const DECIDED_DAYS = 30;
// Requests this approver may look back on after a decision (last 30 days): their team's for a Manager, everyone else's
// for a final approver. The rejection reason is shown there, so approvers can see why a request was turned down.
const recentlyDecidedScope = async (user) => {
  const since = new Date(Date.now() - DECIDED_DAYS * 86400000);
  const scopes = [];
  if (hasRole(user, 'manager')) {
    scopes.push({
      employeeId: { $in: (await teamIdsOf(user)).filter(id => String(id) !== String(user._id)) },
      $or: [
        { status: { $in: ['approved', 'rejected'] }, 'approval.approvedAt': { $gte: since } },
        { 'approval.managerApprovedAt': { $gte: since } }
      ]
    });
  }
  if (isFinalApprover(user)) {
    scopes.push({ employeeId: { $ne: user._id }, status: { $in: ['approved', 'rejected'] }, 'approval.approvedAt': { $gte: since } });
  }
  if (!scopes.length) return null;
  return scopes.length === 1 ? scopes[0] : { $or: scopes };
};

// The public JSON of a request with its private reason removed for people who may not see it.
const leaveFor = (context, user, leave) => {
  const json = leave.toPublicJSON();
  if (!canSeeReason(context, user, leave)) json.reason = undefined;
  return json;
};

const DAY_MS = 86400000;
const LEAVE_TYPES = Leave.schema.path('type').enumValues;

// [first India day start, day after the last India day) covered by a request.
const indiaDayRange = (start, end) => ({
  start: calendarDayStart(indiaDayKey(start)),
  end: new Date(calendarDayStart(indiaDayKey(end)).getTime() + DAY_MS)
});

// Days of a request that fall inside a calendar period, so a request crossing the period edge is split.
const daysInPeriod = (leave, period) => {
  if (leave.type === 'Permission') return leave.durationInDays;
  const range = indiaDayRange(leave.startDate, leave.endDate);
  const from = Math.max(range.start.getTime(), period.start.getTime());
  const to = Math.min(range.end.getTime(), period.end.getTime());
  const days = Math.max(0, Math.round((to - from) / DAY_MS));
  return leave.isFullDay === false ? days / 2 : days;
};

// A full-day request may not overlap any pending or approved request of the same person;
// two partial-day requests (half days, Permission hours) may share a day.
const findOverlappingLeave = (employeeId, start, end, isFullDay, excludeId) => {
  const range = indiaDayRange(start, end);
  return Leave.exists({
    employeeId,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    status: { $in: ['submitted', 'approved'] },
    ...overlapQuery(range.start, range.end),
    ...(isFullDay ? {} : { isFullDay: true })
  });
};

// Permission is asked in hours: half an hour up to a whole day (the same range the route validation allows).
const validPermissionHours = (hours) => Number.isFinite(Number(hours)) && Number(hours) >= 0.5 && Number(hours) <= 24;
const PERMISSION_HOURS_MESSAGE = 'Hours must be between 0.5 and 24 for Permission type';

const invalidId = (res) => res.status(400).json({ error: 'Validation failed', details: 'Invalid leave id' });

// Create a new leave request
const createLeave = async (req, res) => {
  try {
    const { type, startDate, endDate, hours, reason, timezone = 'Asia/Kolkata' } = req.body;

    // Validation
    if (!type || !startDate || !endDate) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Type, start date, and end date are required'
      });
    }

    // Special validation for Permission type
    if (type === 'Permission') {
      if (!validPermissionHours(hours)) {
        return res.status(400).json({
          error: 'Validation failed',
          details: PERMISSION_HOURS_MESSAGE
        });
      }
    }

    // Parse dates
    const start = parseDateInput(startDate);
    const end = parseDateInput(endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Invalid date format'
      });
    }

    if (end < start) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'End date cannot be before start date'
      });
    }

    const rangeProblem = leaveRangeProblem(start, end);
    if (rangeProblem) return res.status(400).json({ error: 'Validation failed', details: rangeProblem });

    const isFullDay = type === 'Permission' ? false : (typeof req.body.isFullDay === 'boolean' ? req.body.isFullDay : true);
    const singleDay = indiaDayKey(start) === indiaDayKey(end);
    if (type === 'Permission' && !singleDay) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'A Permission request must be for a single day'
      });
    }
    if (!isFullDay && !singleDay) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'A half-day request must be for a single day'
      });
    }

    if (await findOverlappingLeave(req.user._id, start, end, isFullDay)) {
      return res.status(409).json({
        error: 'Overlapping request',
        details: 'You already have a pending or approved request for some of these days'
      });
    }

    // Generate unique leave ID using atomic counter
    const seq = await getNextLeaveSequence();
    const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date()));
    const leaveId = `leave_${year}_${String(seq).padStart(5, '0')}`;

    // Create leave request
    const leave = new Leave({
      leaveId,
      employeeId: req.user._id,
      type,
      startDate: start,
      endDate: end,
      isFullDay,
      hours: type === 'Permission' ? hours : null,
      reason: reason || '',
      timezone,
      createdBy: req.user._id
    });

    await leave.save();

    // Populate employee details
    await leave.populate('employeeId', 'name email');

    // Create audit log
    await createAuditLog(req.user._id, 'LEAVE_CREATE', 'LEAVE', {
      leaveId: leave.leaveId,
      type: leave.type,
      startDate: leave.startDate,
      endDate: leave.endDate,
      ipAddress: req.ip,
      userAgent: req.get('User-Agent')
    });

    res.status(201).json({
      message: 'Leave request created successfully',
      leave: leave.toPublicJSON()
    });
  } catch (error) {
    console.error('Create leave error:', error);
    console.error('Error details:', error.message);
    console.error('Error stack:', error.stack);
    res.status(500).json({ error: 'Failed to create leave request' });
  }
};

// Get user's leave requests
const getUserLeaves = async (req, res) => {
  try {
    const { year, month, status, type, page = 1, limit = 50 } = req.query;
    const userId = req.user._id;

    // Build query
    const query = { employeeId: userId };

    // Include requests that cross a month or year boundary.
    if (year) {
      const period = calendarPeriod(Number(year), month ? Number(month) : undefined);
      Object.assign(query, overlapQuery(period.start, period.end));
    }

    if (status) {
      query.status = status;
    }

    if (type) {
      query.type = type;
    }

    // Calculate pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Get leaves with pagination
    const leaves = await Leave.find(query)
      .populate('employeeId', 'name email')
      .populate('approval.approvedBy', 'name email')
      .sort({ startDate: -1, createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    const total = await Leave.countDocuments(query);

    // Calculate summary statistics for the year
    let yearSummary = null;
    if (year) {
      // India calendar year; requests crossing New Year count only their days inside this year.
      const yearPeriod = calendarPeriod(Number(year));
      const yearQuery = {
        employeeId: userId,
        ...overlapQuery(yearPeriod.start, yearPeriod.end),
        status: 'approved'
      };

      const yearLeaves = await Leave.find(yearQuery);

      yearSummary = {
        totalLeaveDays: 0,
        plannedLeaveDays: 0,
        unplannedLeaveDays: 0,
        wfhDays: 0,
        permissionHours: 0,
        businessTripDays: 0,
        odDays: 0,
        flexiDays: 0
      };

      yearLeaves.forEach(leave => {
        const days = daysInPeriod(leave, yearPeriod);

        switch (leave.type) {
          case 'Planned Leave':
            yearSummary.plannedLeaveDays += days;
            yearSummary.totalLeaveDays += days;
            break;
          case 'Unplanned Leave':
            yearSummary.unplannedLeaveDays += days;
            yearSummary.totalLeaveDays += days;
            break;
          case 'WFH':
            yearSummary.wfhDays += days;
            break;
          case 'Permission':
            yearSummary.permissionHours += leave.hours || 0;
            yearSummary.totalLeaveDays += days;
            break;
          case 'Business Trip':
            yearSummary.businessTripDays += days;
            break;
          case 'OD':
            yearSummary.odDays += days;
            break;
          case 'Flexi':
            yearSummary.flexiDays += days;
            break;
        }
      });
    }

    res.json({
      leaves: leaves.map(leave => leave.toPublicJSON()),
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit))
      },
      yearSummary
    });
  } catch (error) {
    console.error('Get user leaves error:', error);
    res.status(500).json({ error: 'Failed to fetch leave requests' });
  }
};

// Get the pending leave requests waiting for this person: a Manager's team at step 1, or an admin's final approvals
const getPendingLeaves = async (req, res) => {
  try {


    const { page = 1, limit = 50 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const scope = (await pendingScope(req.user)) || { _id: null };

    const pendingLeaves = await Leave.find(scope)
      .populate('employeeId', 'name email department')
      .sort({ createdAt: -1 }) // Newest first for dashboard visibility
      .skip(skip)
      .limit(parseInt(limit));

    const total = await Leave.countDocuments(scope);

    // The person's hours for the week before the leave, so the request is read beside their recent work.
    const hours = await hoursBeforeLeave(pendingLeaves);
    const context = await approverContext(req.user);

    // Read-only lists beside the ones to decide: requests still with the Manager (final approvers only), and recent decisions.
    const waiting = isFinalApprover(req.user)
      ? await Leave.find(await waitingForManagerScope(req.user)).populate('employeeId', 'name email department').sort({ createdAt: -1 }).limit(50)
      : [];
    const decidedScope = await recentlyDecidedScope(req.user);
    const decided = decidedScope
      ? await Leave.find(decidedScope).populate('employeeId', 'name email department').populate('approval.approvedBy', 'name').sort({ updatedAt: -1 }).limit(20)
      : [];

    res.json({
      leaves: pendingLeaves.map(leave => ({ ...leaveFor(context, req.user, leave), step: stepFor(context, req.user, leave), timesheet: hours.get(String(leave._id)) || null })),
      waiting: waiting.map(leave => ({ ...leaveFor(context, req.user, leave), step: null })),
      decided: decided.map(leave => ({ ...leaveFor(context, req.user, leave), step: null })),
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    console.error('Get pending leaves error:', error);
    res.status(500).json({ error: 'Failed to fetch pending leaves' });
  }
};

// Approve or reject a leave request
const approveLeave = async (req, res) => {
  try {
    const { leaveId } = req.params;
    const { action, notes = '', rejectionReason = '' } = req.body;

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Action must be either "approve" or "reject"'
      });
    }

    if (action === 'reject' && !String(rejectionReason || '').trim()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'A rejection reason is required'
      });
    }

    if (!mongoose.isValidObjectId(leaveId)) return invalidId(res);

    // Find the leave request
    const leave = await Leave.findById(leaveId).populate('employeeId', 'name email');

    if (!leave) {
      return res.status(404).json({
        error: 'Leave not found',
        details: 'The specified leave request does not exist'
      });
    }

    // A request that is already decided (LV-001). Only approvers reach this route, so saying so reveals nothing new.
    if (leave.status !== 'submitted') {
      return res.status(409).json({ error: 'Leave already decided', details: 'This leave request was already approved or rejected' });
    }

    // Check authorization: which step is this person allowed to decide?
    const step = await approvalStep(req.user, leave);
    if (!step && String(leave.employeeId?._id || leave.employeeId) === String(req.user._id)) {
      return res.status(403).json({ error: 'You cannot decide your own leave request', errorCode: 'LV-002' });
    }
    // The final approver can see a request from the day it is sent, but decides only after the Manager has.
    if (!step && isFinalApprover(req.user) && !leave.approval?.managerApprovedAt) {
      return res.status(403).json({ error: 'Waiting for the Manager', details: 'The Manager must approve this request before the final approval.' });
    }
    if (!step) {
      return res.status(403).json({
        error: 'Access denied',
        details: 'You are not authorized to approve this leave request'
      });
    }

    const now = new Date();
    let updateData;
    if (action === 'approve' && step === 'manager') {
      // Step 1: the request stays open and moves on to the final approver, marked as approved by the Manager.
      updateData = {
        'approval.managerApprovedBy': req.user._id,
        'approval.managerApprovedByName': req.user.name,
        'approval.managerApprovedAt': now,
        'approval.managerNotes': notes
      };
    } else {
      updateData = {
        status: action === 'approve' ? 'approved' : 'rejected',
        'approval.approvedBy': req.user._id,
        'approval.approvedAt': now,
        'approval.notes': notes,
        'approval.decidedStep': step
      };
      if (action === 'reject') updateData['approval.rejectionReason'] = rejectionReason;
    }

    // Decide only if nobody else did it first: two people clicking at once cannot both win.
    const open = { _id: leaveId, status: 'submitted' };
    if (step === 'manager') open['approval.managerApprovedAt'] = null;
    const updatedLeave = await Leave.findOneAndUpdate(open, updateData, { new: true, runValidators: false })
      .populate('employeeId', 'name email');

    if (!updatedLeave) {
      return res.status(409).json({
        error: 'Leave already decided',
        details: 'This leave request was already approved or rejected'
      });
    }

    // Create audit log
    await createAuditLog(req.user._id, action === 'approve' && step === 'manager' ? 'LEAVE_MANAGER_APPROVE' : `LEAVE_${action.toUpperCase()}`, 'LEAVE', {
      leaveId: updatedLeave.leaveId,
      employeeId: updatedLeave.employeeId._id,
      employeeName: updatedLeave.employeeId.name,
      type: updatedLeave.type,
      startDate: updatedLeave.startDate,
      endDate: updatedLeave.endDate,
      // Free-text notes can hold personal details, so the audit records only that one was given, not its text.
      notesGiven: !!String(notes || '').trim(),
      rejectionReasonGiven: action === 'reject',
      ipAddress: req.ip,
      userAgent: req.get('User-Agent')
    });

    res.json({
      message: action === 'approve' && step === 'manager'
        ? 'Approved by you. It now waits for the final approval.'
        : `Leave request ${action}d successfully`,
      leave: updatedLeave.toPublicJSON()
    });
  } catch (error) {
    console.error('Approve leave error:', error);
    res.status(500).json({ error: 'Failed to process leave approval' });
  }
};

// Update a leave request (only if submitted)
const updateLeave = async (req, res) => {
  try {
    const { leaveId } = req.params;
    const { type, startDate, endDate, hours, reason, timezone } = req.body;

    if (!mongoose.isValidObjectId(leaveId)) return invalidId(res);

    const leave = await Leave.findById(leaveId);

    if (!leave) {
      return res.status(404).json({
        error: 'Leave not found',
        details: 'The specified leave request does not exist'
      });
    }

    // Check if user can edit this leave
    if (!leave.canEdit(req.user._id)) {
      return res.status(403).json({
        error: 'Access denied',
        details: 'You can only edit your own submitted leave requests'
      });
    }

    // Work out the request as it will be after this (possibly partial) edit, then validate it.
    const wasPermission = leave.type === 'Permission';
    const nextType = type || leave.type;
    const nextStart = startDate ? parseDateInput(startDate) : leave.startDate;
    const nextEnd = endDate ? parseDateInput(endDate) : leave.endDate;
    const nextHours = nextType === 'Permission' ? (hours ?? (wasPermission ? leave.hours : null)) : null;

    if (nextType === 'Permission') {
      if (!validPermissionHours(nextHours)) {
        return res.status(400).json({
          error: 'Validation failed',
          details: PERMISSION_HOURS_MESSAGE
        });
      }
    }

    if (isNaN(nextStart.getTime()) || isNaN(nextEnd.getTime())) {
      return res.status(400).json({ error: 'Validation failed', details: 'Invalid date format' });
    }
    if (nextEnd < nextStart) {
      return res.status(400).json({ error: 'Validation failed', details: 'End date cannot be before start date' });
    }

    // An old request can still have its note or type corrected; only new dates are checked.
    const sameDays = indiaDayKey(nextStart) === indiaDayKey(leave.startDate) && indiaDayKey(nextEnd) === indiaDayKey(leave.endDate);
    const rangeProblem = sameDays ? null : leaveRangeProblem(nextStart, nextEnd);
    if (rangeProblem) return res.status(400).json({ error: 'Validation failed', details: rangeProblem });

    // Keep an existing half-day setting on edit; Permission is hour-based, never a full day.
    let nextIsFullDay = leave.isFullDay;
    if (nextType === 'Permission') nextIsFullDay = false;
    else if (typeof req.body.isFullDay === 'boolean') nextIsFullDay = req.body.isFullDay;
    else if (wasPermission) nextIsFullDay = true;

    const singleDay = indiaDayKey(nextStart) === indiaDayKey(nextEnd);
    if (nextType === 'Permission' && !singleDay) {
      return res.status(400).json({ error: 'Validation failed', details: 'A Permission request must be for a single day' });
    }
    if (!nextIsFullDay && !singleDay) {
      return res.status(400).json({ error: 'Validation failed', details: 'A half-day request must be for a single day' });
    }

    if (await findOverlappingLeave(leave.employeeId, nextStart, nextEnd, nextIsFullDay, leave._id)) {
      return res.status(409).json({
        error: 'Overlapping request',
        details: 'You already have a pending or approved request for some of these days'
      });
    }

    leave.type = nextType;
    leave.startDate = nextStart;
    leave.endDate = nextEnd;
    leave.hours = nextHours;
    leave.isFullDay = nextIsFullDay;
    if (reason !== undefined) leave.reason = reason;
    if (timezone) leave.timezone = timezone;

    await leave.save();

    // Create audit log
    await createAuditLog(req.user._id, 'LEAVE_UPDATE', 'LEAVE', {
      leaveId: leave.leaveId,
      ipAddress: req.ip,
      userAgent: req.get('User-Agent')
    });

    res.json({
      message: 'Leave request updated successfully',
      leave: leave.toPublicJSON()
    });
  } catch (error) {
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ error: 'Validation failed', details: error.message });
    }
    console.error('Update leave error:', error);
    res.status(500).json({ error: 'Failed to update leave request' });
  }
};

// Delete a leave request (only if submitted)
const deleteLeave = async (req, res) => {
  try {
    const { leaveId } = req.params;

    if (!mongoose.isValidObjectId(leaveId)) return invalidId(res);

    const leave = await Leave.findById(leaveId);

    if (!leave) {
      return res.status(404).json({
        error: 'Leave not found',
        details: 'The specified leave request does not exist'
      });
    }

    // Check if user can delete this leave
    if (!leave.canDelete(req.user._id)) {
      return res.status(403).json({
        error: 'Access denied',
        details: 'You can only delete your own submitted leave requests'
      });
    }

    await Leave.findByIdAndDelete(leaveId);

    // Create audit log
    await createAuditLog(req.user._id, 'LEAVE_DELETE', 'LEAVE', {
      leaveId: leave.leaveId,
      type: leave.type,
      startDate: leave.startDate,
      endDate: leave.endDate,
      ipAddress: req.ip,
      userAgent: req.get('User-Agent')
    });

    res.json({
      message: 'Leave request deleted successfully'
    });
  } catch (error) {
    console.error('Delete leave error:', error);
    res.status(500).json({ error: 'Failed to delete leave request' });
  }
};

// Get organization-wide leave analytics (admin)
const getLeaveAnalytics = async (req, res) => {
  try {


    const { year = Number(indiaDayKey().slice(0, 4)), month } = req.query;

    // India calendar period; requests crossing its edges count only their days inside it.
    const period = calendarPeriod(parseInt(year), month ? parseInt(month) : undefined);

    // Get all approved leaves in the date range
    const leaves = await Leave.find({
      status: 'approved',
      ...overlapQuery(period.start, period.end)
    }).populate('employeeId', 'name email department');

    // Get all active employees
    const employees = await User.find({ isActive: true }).select('name email department');

    // Calculate organization summary
    const orgSummary = {
      totalEmployees: employees.length,
      employeesOnLeave: 0,
      totalLeaveDays: 0,
      leavesByType: {},
      leavesByDepartment: {},
      employeeSummaries: []
    };

    // Group leaves by employee
    const employeeLeaves = {};
    leaves.forEach(leave => {
      const empId = leave.employeeId._id.toString();
      if (!employeeLeaves[empId]) {
        employeeLeaves[empId] = {
          employee: leave.employeeId,
          leaves: [],
          summary: {
            totalLeaveDays: 0,
            plannedLeaveDays: 0,
            unplannedLeaveDays: 0,
            wfhDays: 0,
            permissionHours: 0,
            businessTripDays: 0,
            odDays: 0,
            flexiDays: 0
          }
        };
      }
      employeeLeaves[empId].leaves.push(leave);
    });

    // Calculate summaries
    Object.values(employeeLeaves).forEach(({ employee, leaves, summary }) => {
      leaves.forEach(leave => {
        const days = daysInPeriod(leave, period);

        // Update by type
        if (!orgSummary.leavesByType[leave.type]) {
          orgSummary.leavesByType[leave.type] = 0;
        }
        orgSummary.leavesByType[leave.type] += days;

        // Update by department
        const dept = employee.department || 'Unknown';
        if (!orgSummary.leavesByDepartment[dept]) {
          orgSummary.leavesByDepartment[dept] = 0;
        }
        orgSummary.leavesByDepartment[dept] += days;

        // Update employee summary and org-level leave totals
        switch (leave.type) {
          case 'Planned Leave':
            summary.plannedLeaveDays += days;
            summary.totalLeaveDays += days;
            orgSummary.totalLeaveDays += days;
            break;
          case 'Unplanned Leave':
            summary.unplannedLeaveDays += days;
            summary.totalLeaveDays += days;
            orgSummary.totalLeaveDays += days;
            break;
          case 'WFH':
            summary.wfhDays += days;
            break;
          case 'Permission':
            summary.permissionHours += leave.hours || 0;
            summary.totalLeaveDays += days;
            orgSummary.totalLeaveDays += days;
            break;
          case 'Business Trip':
            summary.businessTripDays += days;
            break;
          case 'OD':
            summary.odDays += days;
            break;
          case 'Flexi':
            summary.flexiDays += days;
            break;
        }
      });

      orgSummary.employeeSummaries.push({
        employee: {
          id: employee._id,
          name: employee.name,
          email: employee.email,
          department: employee.department
        },
        ...summary
      });
    });

    // Add employees with no leaves
    employees.forEach(emp => {
      const empId = emp._id.toString();
      if (!employeeLeaves[empId]) {
        orgSummary.employeeSummaries.push({
          employee: {
            id: emp._id,
            name: emp.name,
            email: emp.email,
            department: emp.department
          },
          totalLeaveDays: 0,
          plannedLeaveDays: 0,
          unplannedLeaveDays: 0,
          wfhDays: 0,
          permissionHours: 0,
          businessTripDays: 0,
          odDays: 0,
          flexiDays: 0
        });
      }
    });

    orgSummary.employeesOnLeave = Object.keys(employeeLeaves).length;

    // Sort employee summaries by total leave days
    orgSummary.employeeSummaries.sort((a, b) => b.totalLeaveDays - a.totalLeaveDays);

    res.json({
      period: month ? `${year}-${String(month).padStart(2, '0')}` : year.toString(),
      summary: orgSummary
    });
  } catch (error) {
    console.error('Get leave analytics error:', error);
    res.status(500).json({ error: 'Failed to fetch leave analytics' });
  }
};

// Get today's leave status (who is currently on leave/WFH)
const getTodayLeaves = async (req, res) => {
  try {
    // "Today" is the India calendar day, whatever time zone the server runs in.
    const todayKey = indiaDayKey();
    const today = calendarDayStart(todayKey);
    const tomorrow = new Date(today.getTime() + DAY_MS);

    const todayLeaves = await Leave.find({
      status: 'approved',
      ...overlapQuery(today, tomorrow)
    }).populate('employeeId', 'name email department');
    const context = await approverContext(req.user);

    const response = {
      date: todayKey,
      employees: todayLeaves.map(leave => ({
        employee: {
          id: leave.employeeId._id,
          name: leave.employeeId.name,
          email: leave.employeeId.email,
          department: leave.employeeId.department
        },
        leaveType: leave.type,
        reason: canSeeReason(context, req.user, leave) ? leave.reason : undefined,
        isFullDay: leave.isFullDay,
        hours: leave.hours
      }))
    };

    res.json(response);
  } catch (error) {
    console.error('Get today leaves error:', error);
    res.status(500).json({ error: 'Failed to fetch today\'s leaves' });
  }
};

// Get leaves within a date range for calendar view
const getLeavesByDateRange = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Start date and end date are required'
      });
    }

    const start = calendarDayStart(startDate);
    const lastDay = calendarDayStart(endDate);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(lastDay.getTime()) || lastDay < start) {
      return res.status(400).json({ error: 'Use valid YYYY-MM-DD dates with end date on or after start date' });
    }
    const end = new Date(lastDay.getTime() + 86400000);
    const query = overlapQuery(start, end);

    // Find leaves that overlap with the date range
    // Show all leaves (submitted, approved, rejected) for calendar visibility
    const leaves = await Leave.find(query).populate('employeeId', 'name email department');

    // A leave's reason is private (see canSeeReason). The same people also see why a request was rejected.
    const context = await approverContext(req.user);

    const response = {
      startDate,
      endDate,
      leaves: leaves.map(leave => ({
        id: leave._id,
        startDate: leave.startDate.toISOString(),
        endDate: leave.endDate.toISOString(),
        leaveType: leave.type,
        status: leave.status,
        reason: canSeeReason(context, req.user, leave) ? leave.reason : undefined,
        rejectionReason: leave.status === 'rejected' && canSeeReason(context, req.user, leave) ? leave.approval?.rejectionReason || '' : undefined,
        hours: leave.hours,
        isFullDay: leave.isFullDay,
        employee: {
          id: leave.employeeId._id,
          name: leave.employeeId.name,
          email: leave.employeeId.email,
          department: leave.employeeId.department
        },
        employeeEmail: leave.employeeId.email
      }))
    };

    res.json(response);
  } catch (error) {
    console.error('Get leaves by date range error:', error);
    res.status(500).json({ error: 'Failed to fetch leaves by date range' });
  }
};

// Bulk upload leave data (admin only)
const createBulkLeaves = async (req, res) => {
  try {


    const { leaves } = req.body;

    if (!leaves || !Array.isArray(leaves) || leaves.length === 0) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Leaves array is required and must not be empty'
      });
    }

    if (leaves.length > 100) {
      return res.status(400).json({
        error: 'Validation failed',
        details: 'Maximum 100 leaves can be uploaded at once'
      });
    }

    const results = [];
    let successCount = 0;
    let errorCount = 0;

    for (const [index, leaveData] of leaves.entries()) {
      // Each row is checked on its own: good rows are saved and bad rows are reported, by their row number.
      const row = Number.isInteger(leaveData?.row) ? leaveData.row : index + 1;
      const fail = (error) => {
        results.push({ row, employeeEmail: leaveData?.employeeEmail || 'Unknown', success: false, error });
        errorCount++;
      };
      try {
        // Validate required fields
        if (!leaveData?.employeeEmail || !leaveData.startDate || !leaveData.endDate || !leaveData.leaveType) {
          fail('Missing required fields');
          continue;
        }

        if (!LEAVE_TYPES.includes(leaveData.leaveType)) {
          fail(`Unknown leave type "${leaveData.leaveType}"`);
          continue;
        }

        // Find employee by email
        const employee = await User.findOne({ email: String(leaveData.employeeEmail).toLowerCase().trim(), isActive: true });
        if (!employee) {
          fail('Employee not found or inactive');
          continue;
        }

        // Parse dates
        const startDate = parseDateInput(leaveData.startDate);
        const endDate = parseDateInput(leaveData.endDate);

        if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
          fail('Invalid date format');
          continue;
        }

        if (endDate < startDate) {
          fail('End date cannot be before start date');
          continue;
        }

        const isPermission = leaveData.leaveType === 'Permission';
        const hours = isPermission ? Number(leaveData.hours ?? 8) : null;
        if (isPermission && !validPermissionHours(hours)) {
          fail(PERMISSION_HOURS_MESSAGE);
          continue;
        }
        if (isPermission && indiaDayKey(startDate) !== indiaDayKey(endDate)) {
          fail('A Permission request must be for a single day');
          continue;
        }

        // The same overlap rule as a single request, so an upload (or a repeated upload) cannot double-book a day.
        if (await findOverlappingLeave(employee._id, startDate, endDate, !isPermission)) {
          fail('This person already has a pending or approved request for some of these days');
          continue;
        }

        // Generate unique leave ID using atomic counter
        const seq = await getNextLeaveSequence();
        const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date()));
        const leaveId = `leave_${year}_${String(seq).padStart(5, '0')}`;

        // Create leave record
        const leave = new Leave({
          leaveId,
          employeeId: employee._id,
          type: leaveData.leaveType,
          startDate: startDate,
          endDate: endDate,
          isFullDay: !isPermission,
          hours,
          reason: leaveData.reason || '',
          timezone: 'Asia/Kolkata',
          status: 'approved', // Bulk upload leaves are pre-approved
          createdBy: req.user._id,
          approval: {
            approvedBy: req.user._id,
            approvedAt: new Date(),
            notes: 'Bulk uploaded'
          }
        });

        await leave.save();

        // Create audit log
        await createAuditLog(req.user._id, 'LEAVE_BULK_CREATE', 'LEAVE', {
          leaveId: leave.leaveId,
          employeeId: employee._id,
          employeeName: employee.name,
          type: leave.type,
          startDate: leave.startDate,
          endDate: leave.endDate,
          ipAddress: req.ip,
          userAgent: req.get('User-Agent')
        });

        results.push({
          row,
          employeeEmail: leaveData.employeeEmail,
          success: true,
          leaveId: leave.leaveId
        });
        successCount++;

      } catch (error) {
        console.error(`Error creating leave for row ${row}:`, error);
        fail(error.name === 'ValidationError' ? error.message : 'Could not save this row');
      }
    }

    res.status(200).json({
      message: `Bulk upload completed. ${successCount} successful, ${errorCount} failed.`,
      summary: {
        total: leaves.length,
        successful: successCount,
        failed: errorCount
      },
      results: results
    });

  } catch (error) {
    console.error('Bulk upload error:', error);
    res.status(500).json({ error: 'Failed to process bulk upload' });
  }
};

export {
  createLeave,
  getUserLeaves,
  getPendingLeaves,
  approveLeave,
  updateLeave,
  deleteLeave,
  getLeaveAnalytics,
  getTodayLeaves,
  getLeavesByDateRange,
  createBulkLeaves
};