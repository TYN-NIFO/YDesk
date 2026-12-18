// Date and hours rules for timesheet entries. All days are India calendar days (Asia/Kolkata, +05:30).
const OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const MAX_DAY_HOURS = 24;
export const MAX_RANGE_DAYS = 62;

// Today's date in India, as YYYY-MM-DD.
export const istToday = (now = new Date()) => new Date(now.getTime() + OFFSET_MS).toISOString().slice(0, 10);

export const isCalendarDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // An impossible day such as 2026-13-01 gives an invalid date; 2026-02-30 rolls over to March and no longer matches.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const addDays = (day, count) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

export const daysBetween = (from, to) => Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000);

// How many days back an entry can still be added or changed (BRD FR-12, proposed 7). Set TIMESHEET_EDIT_WINDOW_DAYS to change.
export const editWindowDays = () => {
  const days = Number.parseInt(process.env.TIMESHEET_EDIT_WINDOW_DAYS, 10);
  return Number.isInteger(days) && days >= 0 && days <= 60 ? days : 7;
};

export const roundHours = (hours) => Math.round(hours * 100) / 100;

// Returns a message when the day can't be used for adding or changing an entry, otherwise null.
export const dayProblem = (day, now = new Date()) => {
  if (!isCalendarDay(day)) return 'Date must be a valid day (YYYY-MM-DD)';
  const today = istToday(now);
  if (day > today) return 'Future dates are not allowed';
  const earliest = addDays(today, -editWindowDays());
  if (day < earliest) return `Entries can only be added or changed for the last ${editWindowDays()} days`;
  return null;
};
