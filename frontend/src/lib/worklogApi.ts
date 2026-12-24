import { api } from './api';
import authService from './authService';

// Plan and blockers, quick fill and summary calls that sit on top of the timesheet.
export type Day = { date: string; kind: 'work' | 'part' | 'leave' | 'holiday' | 'off'; label: string; expected: number; editable: boolean; problem: string | null; missing: boolean };
export type MyWeek = { weekStart: string; today: string; expectedDailyHours: number; editWindowDays: number; days: Day[] };
export type Done = { _id: string; project: string; activity: string; hours: number; description: string };
export type Status = { _id: string; next: string; blocker: string; blockerProjectId: string | null; blockerResolvedAt: string | null };
export type MyStatus = { date: string; status: Status | null; previous: { date: string; next: string } | null; done: Done[]; editable: boolean };
export type Pin = { projectId: string; activityId: string; project: { name: string }; activity: { name: string } };
export type NamedHours = { name: string; hours: number; people?: number };

const worklogApi = api.enhanceEndpoints({ addTagTypes: ['Worklog'] }).injectEndpoints({
  endpoints: (builder) => {
    // Reads refresh whenever entries or anything here changes.
    const read = <Result, Args = void>(url: (args: Args) => string) => builder.query<Result, Args>({ query: url, providesTags: ['Worklog', 'Timesheet'] });
    const write = <Result, Args>(method: string, url: (args: Args) => string, body?: (args: Args) => unknown) =>
      builder.mutation<Result, Args>({ query: args => ({ url: url(args), method, ...(body ? { body: body(args) } : {}) }), invalidatesTags: (_result, error) => (error ? [] : ['Worklog', 'Timesheet']) });
    return {
      getMyWeek: read<MyWeek, string>(date => `/worklog/week?date=${date}`),
      getMyStatus: read<MyStatus, string>(date => `/worklog/status?date=${date}`),
      saveMyStatus: write<unknown, { date: string; next: string; blocker: string; blockerProjectId: string | null }>('PUT', () => '/worklog/status', body => body),
      getPins: read<{ pins: Pin[] }>(() => '/worklog/pins'),
      savePins: write<unknown, { projectId: string; activityId: string }[]>('PUT', () => '/worklog/pins', pins => ({ pins })),
      copyEntries: write<{ created: number; skipped: { date: string; reason: string }[] }, { to: string }>('POST', () => '/worklog/copy', body => body),
      getMySummary: read<{ month: string; totalHours: number; daysLogged: number; projects: NamedHours[] }, string>(month => `/worklog/summary?month=${month}`),
    };
  },
});

export const {
  useGetMyWeekQuery, useGetMyStatusQuery, useSaveMyStatusMutation,
  useGetPinsQuery, useSavePinsMutation, useCopyEntriesMutation, useGetMySummaryQuery,
} = worklogApi;

export async function downloadMonth(month: string) {
  const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api'}/worklog/summary/export?month=${month}`, { headers: { Authorization: `Bearer ${authService.getAccessToken()}` }, credentials: 'include' });
  if (!response.ok) throw new Error('Could not download the file');
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `timesheet-${month}.xlsx`;
  anchor.click();
  URL.revokeObjectURL(url);
}
