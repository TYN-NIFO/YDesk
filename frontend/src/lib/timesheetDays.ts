// Day helpers shared by the timesheet screens. Days are India calendar days written as YYYY-MM-DD,
// the same as the server uses.
export const istToday = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
export const addDays = (day: string, count: number) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + count); return date.toISOString().slice(0, 10); };
export const weekStart = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); // Monday
export const show = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
export const roundHours = (hours: number) => Math.round(hours * 100) / 100;
export const hoursText = (hours: number) => `${roundHours(hours)}`;
// 8.5 reads as "8h 30m", the way people count their day.
export const durationText = (hours: number) => { const minutes = Math.round(hours * 60); return `${Math.floor(minutes / 60)}h ${minutes % 60}m`; };
// What a person may type for hours: 2.5, 2,5, 2:34, 2:34 min, 2h, 2h 34m, 34m, 90 min. Returns hours, or null when it is not understood.
export const parseHours = (value: string): number | null => {
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return null;
  let match = text.match(/^(\d+(?:[.,]\d+)?)$/);
  if (match) return roundHours(Number(match[1].replace(',', '.')));
  // 2:34 means 2 hours 34 minutes (a trailing "h", "hrs" or "min" is allowed and ignored).
  match = text.match(/^(\d+):([0-5]?\d)(?::[0-5]?\d)?\s*(?:h|hr|hrs|hours?|m|min|mins|minutes?)?$/);
  if (match) return roundHours(Number(match[1]) + Number(match[2]) / 60);
  match = text.match(/^(?:(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|hours?))?\s*(?:(\d+)\s*(?:m|min|mins|minutes?))?$/);
  if (match && (match[1] || match[2])) return roundHours(Number((match[1] || '0').replace(',', '.')) + Number(match[2] || 0) / 60);
  match = text.match(/^(\d+(?:[.,]\d+)?)\s*(?:m|min|mins|minutes?)$/);
  if (match) return roundHours(Number(match[1].replace(',', '.')) / 60);
  return null;
};
export const daysBetween = (from: string, to: string) => Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000);
export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());

// Ready-made periods for the report screens.
const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const previousMonth = (day: string) => {
  const [year, month] = day.split('-').map(Number);
  return { from: new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10), to: new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10) };
};
export const PRESETS: { id: string; label: string; range: (today: string) => { from: string; to: string } }[] = [
  { id: 'month', label: 'This month', range: today => ({ from: monthStart(today), to: today }) },
  { id: 'lastMonth', label: 'Last month', range: today => previousMonth(today) },
  { id: 'week', label: 'This week', range: today => ({ from: weekStart(today), to: today }) },
  { id: 'lastWeek', label: 'Last week', range: today => ({ from: addDays(weekStart(today), -7), to: addDays(weekStart(today), -1) }) },
];
