// Which days someone was expected to work. All days are India calendar days (YYYY-MM-DD).
import Leave from '../models/Leave.js';
import Holiday from '../models/Holiday.js';
import { calendarDayStart, overlapQuery } from './leaveDates.js';
import { addDays, daysBetween, istToday, roundHours } from './timesheetRules.js';

// Working from home, on duty and business trips are working days, so only these count as time away.
const AWAY_TYPES = ['Planned Leave', 'Unplanned Leave', 'Flexi'];

export const weekStartOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); // Monday
export const weekdayOf = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const daysIn = (from, to) => Array.from({ length: Math.max(daysBetween(from, to) + 1, 0) }, (_, index) => addDays(from, index));
export const maxDay = (a, b) => (a > b ? a : b);
export const minDay = (a, b) => (a < b ? a : b);
export const joinedOn = (user) => istToday(user.createdAt || user._id.getTimestamp());

// Loads holidays and approved leave once for a set of people, then answers per person and day.
export async function loadCalendar(userIds, from, to, settings) {
  const start = calendarDayStart(from);
  const end = calendarDayStart(addDays(to, 1));
  const [holidayRows, leaves] = await Promise.all([
    Holiday.find({ date: { $gte: start, $lt: end }, isFlexi: { $ne: true } }, 'name date').lean(), // an optional holiday is not a day off for everyone
    Leave.find({ employeeId: { $in: userIds }, status: 'approved', type: { $in: [...AWAY_TYPES, 'Permission'] }, ...overlapQuery(start, end) }, 'employeeId type startDate endDate isFullDay hours').lean()
  ]);
  const holidays = new Map(holidayRows.map(row => [istToday(row.date), row.name]));
  const awayHours = new Map(); // "user day" -> hours away
  for (const leave of leaves) {
    const hours = leave.type === 'Permission' ? (leave.hours || 0) : leave.isFullDay === false ? settings.expectedDailyHours / 2 : settings.expectedDailyHours;
    for (const day of daysIn(maxDay(istToday(leave.startDate), from), minDay(istToday(leave.endDate), to))) {
      const key = `${leave.employeeId} ${day}`;
      awayHours.set(key, (awayHours.get(key) || 0) + hours);
    }
  }
  return {
    // kind: 'off' (weekly day off), 'holiday', 'leave' (whole day), 'part' (some hours away) or 'work'
    day(userId, day) {
      if (holidays.has(day)) return { kind: 'holiday', label: holidays.get(day), expected: 0 };
      if (!settings.workingDays.includes(weekdayOf(day))) return { kind: 'off', label: '', expected: 0 };
      const away = Math.min(awayHours.get(`${userId} ${day}`) || 0, settings.expectedDailyHours);
      if (away >= settings.expectedDailyHours) return { kind: 'leave', label: 'On leave', expected: 0 };
      const expected = roundHours(settings.expectedDailyHours - away);
      return away ? { kind: 'part', label: `${roundHours(away)} h away`, expected } : { kind: 'work', label: '', expected };
    }
  };
}

// The days in a range that count for this person: not before they joined or before tracking began, and not in the future.
export function countedDays(user, from, to, settings, today = istToday()) {
  let first = maxDay(from, joinedOn(user));
  if (settings.trackingFrom) first = maxDay(first, settings.trackingFrom);
  const last = minDay(to, today);
  return first > last ? [] : daysIn(first, last);
}
