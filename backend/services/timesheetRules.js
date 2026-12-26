// Date and hours rules for timesheet entries. All days are India calendar days (Asia/Kolkata, +05:30).
const OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const MAX_DAY_HOURS = 24;
export const MAX_RANGE_DAYS = 62;
export const MAX_EXPORT_DAYS = 366;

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

// Employees can fill in any past day. If the company later wants a limit (BRD FR-12 proposed 7 days), set
// TIMESHEET_EDIT_WINDOW_DAYS (e.g. 31) and older days can no longer be added or changed. Unset means no limit.
export const EARLIEST_DAY = '2020-01-01';
export const editWindowDays = () => {
  const days = Number.parseInt(process.env.TIMESHEET_EDIT_WINDOW_DAYS, 10);
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : null;
};
// The oldest day that can still be added or changed.
export const earliestEditable = (today) => {
  const days = editWindowDays();
  const limit = days === null ? EARLIEST_DAY : addDays(today, -days);
  return limit < EARLIEST_DAY ? EARLIEST_DAY : limit;
};

export const roundHours = (hours) => Math.round(hours * 100) / 100;

// 5.5 -> "5h 30m", the same wording as the Jibble export.
export const durationText = (hours) => {
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
};

// Returns a message when the day can't be used for adding or changing an entry, otherwise null.
export const dayProblem = (day, now = new Date()) => {
  if (!isCalendarDay(day)) return 'Date must be a valid day (YYYY-MM-DD)';
  const today = istToday(now);
  if (day > today) return 'Future dates are not allowed';
  if (day < earliestEditable(today)) return editWindowDays() === null ? `Entries cannot be dated before ${EARLIEST_DAY}` : `Entries can only be added or changed for the last ${editWindowDays()} days`;
  return null;
};
