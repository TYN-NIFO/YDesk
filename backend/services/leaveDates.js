// Attendance reporting uses the organisation's India calendar, not server timezone.
const offset = '+05:30';
export function calendarDayStart(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(NaN);
  const date = new Date(`${value}T00:00:00${offset}`);
  const check = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(check.getTime()) && check.toISOString().slice(0, 10) === value ? date : new Date(NaN);
}
export function calendarPeriod(year, month) {
  const startKey = `${year}-${String(month || 1).padStart(2, '0')}-01`;
  const nextYear = !month || month === 12 ? year + 1 : year;
  const nextMonth = !month || month === 12 ? 1 : month + 1;
  return { start: calendarDayStart(startKey), end: calendarDayStart(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01`) };
}
export const overlapQuery = (start, end) => ({ startDate: { $lt: end }, endDate: { $gte: start } });
// India calendar day (YYYY-MM-DD) of a stored instant. Leaves saved as UTC midnight and as IST midnight both map to the intended day.
export const indiaDayKey = (date = new Date()) => new Date(new Date(date).getTime() + 330 * 60000).toISOString().slice(0, 10);
// The longest single request. Long enough for maternity leave (26 weeks); it catches a wrong year in the end date.
export const MAX_LEAVE_DAYS = 200;
// Returns a message when a request is dated too far back, too far ahead, or runs too long, otherwise null.
export function leaveRangeProblem(start, end, now = new Date()) {
  const [from, to] = [indiaDayKey(start), indiaDayKey(end)];
  const year = Number(indiaDayKey(now).slice(0, 4));
  if (from < `${year - 1}-01-01` || to > `${year + 1}-12-31`) return `Leave dates must be between 1 January ${year - 1} and 31 December ${year + 1}. Check the year.`;
  if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > MAX_LEAVE_DAYS) return `A request can be at most ${MAX_LEAVE_DAYS} days. Check the end date.`;
  return null;
}
// Like new Date(value), but refuses impossible calendar days such as 2026-02-30 instead of rolling them over.
export function parseDateInput(value) {
  const date = new Date(value);
  const day = typeof value === 'string' ? value.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/) : null;
  if (day && !Number.isFinite(calendarDayStart(day[1]).getTime())) return new Date(NaN);
  return date;
}
