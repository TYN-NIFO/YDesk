// Made-up people, projects and work, shared by the local preview (dev-local.js, dev-timesheet.js)
// and the staging database (seed-staging.js). Every account uses an @example.test address.
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const model = async name => (await import(`../models/${name}.js`)).default;
export const ROLE_ACCOUNTS = ['employee', 'manager', 'hr', 'admin', 'finance_manager'];

// One account per role (employee@example.test …) and the claim policy.
export async function createRoleAccounts(password) {
  const [User, Policy] = await Promise.all(['User', 'Policy'].map(model));
  const { validCategories } = await import('../lib/categoryMaster.js');
  for (const role of ROLE_ACCOUNTS) {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name: `Preview ${role.replace('_', ' ')}`, email: `${role}@example.test`, role });
    user.createdBy = user._id;
    user.grievanceAccess = ['admin', 'finance_manager'].includes(role) ? 'handler' : null;
    user.password = password;
    await user.save();
  }
  await Policy.create({ claimCategories: validCategories, requiredDocuments: { default: [] } });
}

// A team of five, clients, projects, activities, six weeks of entries, plans, blockers, a late request, leave and a holiday.
// Needs createRoleAccounts first. With a password, every existing account is given it.
export async function createTimesheetDemo({ password } = {}) {
  const [User, Client, Project, Activity, Entry, Status, Week, Late, Leave, Holiday] = await Promise.all(['User', 'Client', 'Project', 'Activity', 'TimesheetEntry', 'DailyStatus', 'TimesheetWeek', 'LateEntryRequest', 'Leave', 'Holiday'].map(model));
  const { addDays, istToday } = await import('../services/timesheetRules.js');
  const { weekStartOf, weekdayOf, daysIn } = await import('../services/worklogCalendar.js');
  const { calendarDayStart } = await import('../services/leaveDates.js');
  const today = istToday();
  const since = new Date(Date.now() - 120 * 86400000);
  await User.collection.updateMany({}, { $set: { createdAt: since, ...(password ? { passwordHash: bcrypt.hashSync(password, 12) } : {}) } });
  // Accounts hold a list of roles; the plain employee is the one with only `employee`.
  const [employee, supervisor, admin, finance, hr] = await Promise.all([{ roles: ['employee'] }, { roles: 'manager' }, { roles: 'admin' }, { roles: 'finance_manager' }, { roles: 'hr' }].map(query => User.findOne(query)));
  const passwordHash = employee.passwordHash;
  const people = [employee];
  await User.updateOne({ _id: employee._id }, { assignedSupervisor1: supervisor._id, department: 'Engineering' });
  for (const [name, department] of [['Asha Demo', 'Engineering'], ['Kiran Demo', 'Engineering'], ['Meera Demo', 'Design'], ['Vikram Demo', 'Design'], ['Zoya Demo', 'Sales']]) {
    const user = new User({ _id: new mongoose.Types.ObjectId(), name, email: `${name.split(' ')[0].toLowerCase()}@example.test`, role: 'employee', department, passwordHash, assignedSupervisor1: supervisor._id, createdAt: since });
    user.createdBy = admin._id;
    people.push(await user.save());
  }
  const [acme, internal] = await Client.create([{ name: 'Acme Demo Ltd' }, { name: 'TYN-Internal' }]);
  // The manager runs the first two projects, so their team is the same whether it comes from projects or from assignedSupervisor.
  const team = people.map(person => person._id);
  const projects = await Project.create([{ name: 'C-P-Portal', clientId: acme._id, managerId: supervisor._id, memberIds: team }, { name: 'Nifo Platform', clientId: internal._id, managerId: supervisor._id, memberIds: team }, { name: 'TYN-HR', clientId: internal._id }, { name: 'Sales Outreach', clientId: acme._id }]);
  const activities = await Activity.create([{ name: 'Development' }, { name: 'Design' }, { name: 'Meeting' }, { name: 'Testing' }]);
  const WORK = ['Built the new form', 'Fixed review comments', 'Planned the next release', 'Tested the login flow', 'Prepared the client demo'];

  const start = addDays(weekStartOf(today), -42);
  const rows = [];
  for (const [index, person] of [...people, supervisor, finance, admin, hr].entries()) for (const [number, day] of daysIn(start, today).entries()) {
    if (weekdayOf(day) === 0 || (day === today && index % 3 === 0) || (number + index * 3) % 13 === 0) continue;
    const first = 4 + (index + number) % 3;
    for (const [part, hours] of [[0, first], [1, 8 - first + (index === 1 ? 2 : 0)]]) rows.push({ employeeId: person._id, date: day, projectId: projects[(index + part) % 3]._id, activityId: activities[(number + part) % 4]._id, taskRef: '', hours, description: WORK[(number + index + part) % 5], source: 'web', createdBy: person._id, updatedBy: person._id, createdAt: new Date(calendarDayStart(day).getTime() + (18 + (number % 9 === 0 ? 72 : 0)) * 3600000) });
  }
  await Entry.insertMany(rows);
  await Entry.create({ employeeId: people[5]._id, date: addDays(today, -30), projectId: projects[3]._id, activityId: activities[2]._id, hours: 3, description: 'First calls', source: 'web', createdBy: people[5]._id, updatedBy: people[5]._id });
  await Status.create([
    { employeeId: employee._id, date: addDays(today, -1), next: 'Finish the status page' },
    { employeeId: people[1]._id, date: today, next: 'Connect the API', blocker: 'Waiting for the test account', blockerProjectId: projects[0]._id },
    { employeeId: people[2]._id, date: today, next: 'Write the tests' },
    { employeeId: people[4]._id, date: addDays(today, -2), blocker: 'Client has not approved the designs', blockerProjectId: projects[0]._id }
  ]);
  const lastWeek = addDays(weekStartOf(today), -7);
  await Week.create(people.slice(1, 4).map(person => ({ employeeId: person._id, weekStart: lastWeek, status: 'submitted', submittedAt: new Date() })));
  await Late.create({ employeeId: people[2]._id, date: addDays(today, -15), reason: 'Was at the client site without a laptop' });
  await Leave.create({ leaveId: 'preview_1', employeeId: people[3]._id, createdBy: people[3]._id, type: 'Planned Leave', startDate: calendarDayStart(today), endDate: calendarDayStart(addDays(today, 5)), status: 'approved' });
  await Holiday.create({ name: 'Demo holiday', date: calendarDayStart(addDays(weekStartOf(today), 9)), year: Number(addDays(weekStartOf(today), 9).slice(0, 4)), createdBy: admin._id });
  return { entries: rows.length, people: people.length + 3 };
}
