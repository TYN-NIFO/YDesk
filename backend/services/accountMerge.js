import mongoose from 'mongoose';
import User from '../models/User.js';
import Leave from '../models/Leave.js';
import Claim from '../models/Claim.js';
import TimesheetEntry from '../models/TimesheetEntry.js';
import Project from '../models/Project.js';
import Grievance from '../models/Grievance.js';
import Holiday from '../models/Holiday.js';
import Policy from '../models/Policy.js';
import AuditLog from '../models/AuditLog.js';
import RefreshToken from '../models/RefreshToken.js';
import { GoogleLoginCode } from '../models/GoogleLogin.js';
import { OAuthCode, OAuthRefreshToken } from '../models/OAuth.js';
import { normalizeRoles } from '../lib/roles.js';

// Before the single-account roles change, a person with an elevated role had TWO accounts: an employee login for their
// own leave, claims and time, and a role login (manager, HR, finance, admin). This moves everything of the role account
// onto the employee account (the main one), gives that account the role account's roles, and deactivates the role account.
// Which two accounts belong together is never guessed: the caller names the pair.

// Every place a user is pointed at as a plain field. `array` fields are lists of users.
const SIMPLE = [
  [Leave, ['employeeId', 'createdBy', 'approval.approvedBy', 'approval.managerApprovedBy']],
  [Claim, ['employeeId', 'createdBy', 'supervisorApproval.approvedBy', 'financeApproval.approvedBy', 'payment.paidBy']],
  [Grievance, ['employeeId']],
  [Holiday, ['createdBy']],
  [Policy, ['updatedBy']],
  [AuditLog, ['userId']],
  [User, ['assignedSupervisor1', 'assignedSupervisor2']],
  [Project, ['managerId']]
];

const countOf = (Model, filter) => Model.collection.countDocuments(filter);

// Moves the role account ("duplicate") onto the employee account ("primary"). With apply=false nothing is written;
// the result says what would move. Safe to run again: whatever already moved is simply not found a second time.
export async function mergeAccounts(primaryEmail, duplicateEmail, { apply = false, by = null } = {}) {
  const primary = await User.findOne({ email: String(primaryEmail).trim().toLowerCase() }).select('+googleSubject');
  const duplicate = await User.findOne({ email: String(duplicateEmail).trim().toLowerCase() }).select('+googleSubject');
  const report = { primary: primaryEmail, duplicate: duplicateEmail, apply, status: 'ok', moved: {}, notes: [] };
  if (!primary) return { ...report, status: 'error', notes: [`No account with the employee email ${primaryEmail}`] };
  if (!duplicate) return { ...report, status: 'error', notes: [`No account with the role email ${duplicateEmail}`] };
  if (String(primary._id) === String(duplicate._id)) return { ...report, status: 'error', notes: ['Both emails are the same account'] };
  if (duplicate.mergedInto) {
    const same = String(duplicate.mergedInto) === String(primary._id);
    return { ...report, status: same ? 'already merged' : 'error', notes: [same ? 'This pair was merged before' : 'The role account was merged into a different account'] };
  }
  if (primary.mergedInto) return { ...report, status: 'error', notes: ['The employee account was itself merged into another account'] };
  if (!primary.roles.includes('employee')) return { ...report, status: 'error', notes: ['The employee account does not hold the employee role'] };

  const dup = duplicate._id, main = primary._id;
  const move = async (name, run, count) => { report.moved[name] = apply ? await run() : await count(); };

  for (const [Model, paths] of SIMPLE) {
    for (const path of paths) {
      const label = `${Model.modelName}.${path}`;
      await move(label,
        async () => (await Model.collection.updateMany({ [path]: dup }, { $set: { [path]: main } })).modifiedCount,
        () => countOf(Model, { [path]: dup }));
    }
  }
  // The grievance history lists who changed each status.
  await move('Grievance.statusHistory.changedBy',
    async () => (await Grievance.collection.updateMany({ 'statusHistory.changedBy': dup }, { $set: { 'statusHistory.$[h].changedBy': main } }, { arrayFilters: [{ 'h.changedBy': dup }] })).modifiedCount,
    () => countOf(Grievance, { 'statusHistory.changedBy': dup }));
  // Project teams are lists: add the main account, then remove the role account.
  await move('Project.memberIds',
    async () => {
      await Project.collection.updateMany({ memberIds: dup }, { $addToSet: { memberIds: main } });
      return (await Project.collection.updateMany({ memberIds: dup }, { $pull: { memberIds: dup } })).modifiedCount;
    },
    () => countOf(Project, { memberIds: dup }));
  // Time entries have a unique key (person, day, project, activity, task). An entry that would collide is left and reported.
  const entries = await TimesheetEntry.collection.find({ $or: [{ employeeId: dup }, { createdBy: dup }, { updatedBy: dup }] }).toArray();
  let movedEntries = 0;
  for (const entry of entries) {
    const clash = entry.employeeId.equals(dup) && await TimesheetEntry.collection.findOne({ employeeId: main, date: entry.date, projectId: entry.projectId, activityId: entry.activityId, taskRef: entry.taskRef });
    if (clash) { report.notes.push(`Timesheet entry on ${entry.date} was not moved: the main account already has one for the same project, activity and task`); continue; }
    if (apply) {
      const set = {};
      for (const key of ['employeeId', 'createdBy', 'updatedBy']) if (entry[key]?.equals(dup)) set[key] = main;
      await TimesheetEntry.collection.updateOne({ _id: entry._id }, { $set: set });
    }
    movedEntries++;
  }
  report.moved['TimesheetEntry'] = movedEntries;

  const roles = normalizeRoles([...primary.roles, ...duplicate.roles]);
  report.roles = roles;
  if (!apply) return report;

  // Sessions of the role account end. The main account takes the roles, and anything only the role account had.
  await RefreshToken.deleteMany({ userId: dup });
  await GoogleLoginCode.deleteMany({ userId: dup });
  await OAuthCode.deleteMany({ userId: dup });
  await OAuthRefreshToken.deleteMany({ userId: dup });
  const take = { roles };
  if (duplicate.roles.includes('manager') && !primary.supervisorLevel && duplicate.supervisorLevel) take.supervisorLevel = duplicate.supervisorLevel;
  if (!primary.grievanceAccess && duplicate.grievanceAccess) take.grievanceAccess = duplicate.grievanceAccess;
  if (duplicate.googleSubject && !primary.googleSubject) {
    // The Google link follows the person: free it on the role account first (it is unique), then set it on the main one.
    await User.collection.updateOne({ _id: dup }, { $unset: { googleSubject: '' } });
    take.googleSubject = duplicate.googleSubject;
  }
  await User.collection.updateOne({ _id: main }, { $set: take });
  // Nobody ends up as their own Manager.
  await User.collection.updateMany({ _id: main, assignedSupervisor1: main }, { $set: { assignedSupervisor1: null } });
  await User.collection.updateMany({ _id: main, assignedSupervisor2: main }, { $set: { assignedSupervisor2: null } });
  await User.collection.updateOne({ _id: dup }, { $set: { isActive: false, mergedInto: main }, $inc: { tokenVersion: 1 } });
  await AuditLog.create({ userId: by || main, action: 'MERGE_ACCOUNTS', resource: 'USER', details: { primary: String(main), duplicate: String(dup), roles } }).catch(() => {});
  return report;
}

// "employee email, role email" lines. A first line that is a header ("employeeEmail,roleEmail") is skipped.
export const parsePairs = (text) => String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  .map(line => line.split(',').map(cell => cell.trim().replace(/^"|"$/g, '')))
  .filter(cells => cells.length >= 2 && cells[0].includes('@') && cells[1].includes('@'))
  .map(([employeeEmail, roleEmail]) => ({ employeeEmail, roleEmail }));
