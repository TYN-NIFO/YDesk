// Reminder and weekly summary emails. Off until TIMESHEET_EMAILS_ENABLED=true (manual reminders only need email to be set up).
import User from '../models/User.js';
import TimesheetEmail from '../models/TimesheetEmail.js';
import TimesheetEntry from '../models/TimesheetEntry.js';
import { getEmailService } from './mailService.js';
import { istToday } from './timesheetRules.js';
import { getSettings } from './worklogSettings.js';
import { countedDays, loadCalendar, weekStartOf, weekdayOf } from './worklogCalendar.js';
import { companyInsights, isTracked } from './worklogInsights.js';

const SUMMARY_TIME = '17:00'; // Friday, India time
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const longDate = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const istTime = now => new Date(now.getTime() + 5.5 * 3600000).toISOString().slice(11, 16);
const link = path => { try { return new URL(path, process.env.FRONTEND_URL).href; } catch { return ''; } };
const layout = (title, body, action) => `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;color:#0f2347"><h2 style="margin:0 0 12px">${escapeHtml(title)}</h2>${body}${action?.href ? `<p style="margin-top:20px"><a href="${escapeHtml(action.href)}" style="background:#0f2347;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(action.label)}</a></p>` : ''}</div>`;

// Claims the email first, so two runs at the same time cannot both send it. A failed one can be tried again.
async function sendOnce(key, email) {
  try { await TimesheetEmail.create({ key }); } catch (error) {
    if (error?.code !== 11000) throw error;
    if (!(await TimesheetEmail.findOneAndUpdate({ key, status: 'failed' }, { $set: { status: 'sending' } }))) return 'skipped';
  }
  try {
    await getEmailService().sendEmail({ ...email, idempotencyKey: key });
    await TimesheetEmail.updateOne({ key }, { $set: { status: 'sent' } });
    return 'sent';
  } catch (error) {
    console.error('Timesheet email failed:', error.message);
    await TimesheetEmail.updateOne({ key }, { $set: { status: 'failed' } });
    return 'failed';
  }
}

const tally = async (items, send) => {
  const result = { recipients: items.length, sent: 0, skipped: 0, failed: 0 };
  for (const item of items) result[await send(item)] += 1;
  return result;
};

export async function sendMissingReminders(employeeIds, date, { kind = 'auto', sender = null } = {}) {
  const people = await User.find({ _id: { $in: employeeIds }, isActive: true }, 'name email').lean();
  const action = { href: link('/timesheet'), label: 'Open my timesheet' };
  return tally(people, person => {
    const line = `${sender ? `${sender} is asking you to fill in` : 'You have not filled in'} your timesheet for ${longDate(date)}.`;
    return sendOnce(`timesheet-reminder:${kind}:${date}:${person._id}`, {
      to: person.email, subject: `Timesheet reminder: ${longDate(date)}`,
      html: layout(`Hello ${person.name},`, `<p>${escapeHtml(line)}</p><p>It takes about a minute: log your work, then add what is next and anything blocking you.</p>`, action),
      text: `Hello ${person.name},\n\n${line}\n\n${action.href}`
    });
  });
}

async function missingToday(today, settings) {
  const people = (await User.find({ isActive: true }, 'name role roles createdAt').lean()).filter(person => isTracked(person, settings) && countedDays(person, today, today, settings, today).length);
  const ids = people.map(person => person._id);
  const [calendar, logged] = await Promise.all([loadCalendar(ids, today, today, settings), TimesheetEntry.distinct('employeeId', { date: today })]);
  const done = new Set(logged.map(String));
  return ids.filter(id => !done.has(String(id)) && calendar.day(id, today).expected > 0);
}

async function sendWeeklySummary(today, settings, dryRun) {
  const executives = await User.find({ roles: 'hr', isActive: true }, 'name email').lean(); // HR replaces the retired executive role
  if (dryRun || !executives.length) return { recipients: executives.length, sent: 0, skipped: 0, failed: 0 };
  const weekStart = weekStartOf(today);
  const data = await companyInsights(await User.find({ isActive: true }, 'name role roles department createdAt').lean(), weekStart, today, settings, today);
  const rows = data.byProject.slice(0, 8).map(project => `<tr><td style="padding:4px 16px 4px 0">${escapeHtml(project.name)}</td><td style="text-align:right">${project.hours} h</td></tr>`).join('');
  const blockers = data.blockers.slice(0, 8).map(item => `<li><strong>${escapeHtml(item.employee.name)}</strong>${item.project ? ` (${escapeHtml(item.project.name)})` : ''}: ${escapeHtml(item.blocker)}</li>`).join('');
  const risk = data.atRisk.slice(0, 8).map(item => `<li>${escapeHtml(item.name)}: ${escapeHtml(item.reasons.join(', '))}</li>`).join('');
  const headline = `${data.totalHours} hours logged by ${data.peopleLogging} people. ${data.filledPercent === null ? '' : `${data.filledPercent}% of expected days are filled in. `}${data.openBlockers} open blockers.`;
  const action = { href: link('/insights'), label: 'Open the company view' };
  return tally(executives, person => sendOnce(`timesheet-weekly:${weekStart}:${person._id}`, {
    to: person.email, subject: `Weekly work summary: week of ${longDate(weekStart)}`,
    html: layout('This week at a glance', `<p>${escapeHtml(headline)}</p>${rows ? `<h3>Top projects</h3><table>${rows}</table>` : ''}${blockers ? `<h3>Open blockers</h3><ul>${blockers}</ul>` : ''}${risk ? `<h3>Projects to look at</h3><ul>${risk}</ul>` : ''}`, action),
    text: `This week at a glance\n\n${headline}\n\n${data.byProject.slice(0, 8).map(project => `${project.name}: ${project.hours} h`).join('\n')}\n\n${action.href}`
  }));
}

// Called every half hour or so. Sends whatever is due now, once per person per day (or week).
export async function runWorklogEmails({ dryRun = true, now = new Date() } = {}) {
  const settings = await getSettings();
  const today = istToday(now);
  const time = istTime(now);
  const result = { date: today, dryRun, reminders: null, weeklySummary: null };
  if (settings.reminderEnabled && time >= settings.reminderTime) {
    const missing = await missingToday(today, settings);
    result.reminders = dryRun ? { recipients: missing.length, sent: 0, skipped: 0, failed: 0 } : await sendMissingReminders(missing, today);
  }
  if (weekdayOf(today) === 5 && time >= SUMMARY_TIME) result.weeklySummary = await sendWeeklySummary(today, settings, dryRun);
  return result;
}
