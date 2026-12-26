// India calendar days written as YYYY-MM-DD, the same as the server uses.
export const istToday = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
export const addDays = (day: string, count: number) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + count); return date.toISOString().slice(0, 10); };
export const weekStartOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); // Monday
export const showDay = (day: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
export const showWeek = (start: string) => `${showDay(start)} – ${showDay(addDays(start, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
export const errorText = (error: any, fallback: string): string => {
  if (error?.status === 'FETCH_ERROR') return `${fallback}. YDesk could not be reached, please try again in a minute.`;
  if (error?.status === 401) return `${fallback}. Please sign in again.`;
  return error?.data?.error || fallback;
};
