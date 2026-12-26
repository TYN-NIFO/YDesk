// Day helpers shared by the timesheet screens. Days are India calendar days written as YYYY-MM-DD,
// the same as the server uses.
export const istToday = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
export const addDays = (day: string, count: number) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + count); return date.toISOString().slice(0, 10); };
export const weekStart = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); // Monday
export const show = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
export const roundHours = (hours: number) => Math.round(hours * 100) / 100;
export const hoursText = (hours: number) => `${roundHours(hours)}`;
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
