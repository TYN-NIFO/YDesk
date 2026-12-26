// Decides whether an employee may add, change or delete entries on a day.
import TimesheetWeek from '../models/TimesheetWeek.js';
import LateEntryRequest from '../models/LateEntryRequest.js';
import { addDays, dayProblem, isCalendarDay, istToday } from './timesheetRules.js';
import { getSettings } from './worklogSettings.js';
import { weekStartOf } from './worklogCalendar.js';

// How long a day stays open after a late request is approved.
export const LATE_OPEN_DAYS = 3;

export async function entryDayProblem(userId, day) {
  if (!isCalendarDay(day) || day > istToday()) return dayProblem(day);
  const { editWindowDays, weeklyApproval } = await getSettings();
  const week = weeklyApproval ? await TimesheetWeek.findOne({ employeeId: userId, weekStart: weekStartOf(day) }, 'status').lean() : null;
  if (week?.status === 'submitted') return 'This week is waiting for approval. Take it back to change it.';
  if (week?.status === 'approved') return 'This week is approved and can no longer be changed. Ask your approver to return it.';
  if (week?.status === 'returned') return null; // it was sent back to be corrected, however old it is
  if (day >= addDays(istToday(), -editWindowDays)) return null;
  if (await LateEntryRequest.exists({ employeeId: userId, date: day, status: 'approved', openUntil: { $gt: new Date() } })) return null;
  return `Entries can only be added or changed for the last ${editWindowDays} days`;
}
