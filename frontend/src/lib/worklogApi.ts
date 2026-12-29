import { api } from './api';
import authService from './authService';

// Plan and blockers, weekly approval, team, company and administration calls that sit on top of the timesheet.
export type Day = { date: string; kind: 'work' | 'part' | 'leave' | 'holiday' | 'off'; label: string; expected: number; editable: boolean; problem: string | null; missing: boolean; lateRequest: { status: 'pending' | 'approved' | 'refused'; comment: string; openUntil: string | null } | null };
export type MyWeek = { weekStart: string; today: string; expectedDailyHours: number; editWindowDays: number; weeklyApproval: boolean; days: Day[]; week: { status: 'submitted' | 'approved' | 'returned'; comment: string; decidedBy: string | null } | null };
export type Done = { _id: string; project: string; activity: string; hours: number; description: string };
export type Status = { _id: string; next: string; blocker: string; blockerProjectId: string | null; blockerResolvedAt: string | null };
export type MyStatus = { date: string; status: Status | null; previous: { date: string; next: string } | null; done: Done[]; editable: boolean };
export type Pin = { projectId: string; activityId: string; project: { name: string }; activity: { name: string } };
export type PersonDay = { employeeId: string; name: string; department: string; state: 'updated' | 'partial' | 'missing' | 'leave' | 'notExpected'; note: string; expected: number; hours: number; done: Done[]; next: string; blocker: string; blockerResolved: boolean; statusId: string | null; blockerProject: string };
export type Blocker = { _id: string; date: string; blocker: string; employee: { _id: string; name: string }; project: { _id: string; name: string } | null };
export type SubmittedWeek = { _id: string; weekStart: string; status: string; submittedAt: string; decidedAt: string | null; decidedBy: string | null; comment: string; employee: { _id: string; name: string; department?: string }; hours: number; expectedHours: number; missing: string[]; days: Record<string, number> };
export type LateRequest = { _id: string; date: string; reason: string; employee: { name: string } };
export type NamedHours = { name: string; hours: number; people?: number };
export type Attendance = { employeeId: string; name: string; department: string; hours: number; hoursSoFar?: number; todayPending?: number; expectedHours: number; expectedDays: number; filledDays: number; lateDays: number; missing: string[]; filledPercent: number | null };
export type Workload = { weekStart: string; today: string; people: (Attendance & { days: Record<string, number>; load: 'high' | 'low' | 'ok' | 'none' })[]; projects: NamedHours[] };
export type Insights = { from: string; to: string; totalHours: number; peopleLogging: number; filledPercent: number | null; openBlockers: number; byClient: NamedHours[]; byProject: NamedHours[]; byDepartment: NamedHours[]; trend: { weekStart: string; hours: number }[]; atRisk: { projectId: string; name: string; client: string; reasons: string[] }[]; blockers: Blocker[] };
export type Capacity = { weeks: string[]; people: { employeeId: string; name: string; department: string; recentLoad: number | null; weeks: { weekStart: string; hours: number; leaveDays: number }[] }[] };
export type Settings = { expectedDailyHours: number; workingDays: number[]; editWindowDays: number | null; reminderEnabled: boolean; reminderTime: string; trackingFrom: string | null; exemptRoles: string[]; weeklyApproval: boolean };
export type Person = { _id: string; name: string; department?: string; role: string };
export type AdminEntry = { _id: string; date: string; projectId: string; activityId: string; hours: number; description: string; version: number; source: string; project: { name: string } | null; activity: { name: string } | null };
type Facts = { date?: string; hours?: number; project?: string; activity?: string };
export type HistoryItem = Facts & { _id: string; action: string; createdAt: string; by: string; employee: string | null; reason: string; name: string; weekStart: string; changed?: string[]; before?: Facts; after?: Facts };
export type ImportResult = { dryRun: boolean; rows: number; created: number; skipped: number; people: number; hours: number; from: string | null; to: string | null; problemRows: number; problems: { message: string; count: number; rows: number[] }[] };

const worklogApi = api.enhanceEndpoints({ addTagTypes: ['Worklog'] }).injectEndpoints({
  endpoints: (builder) => {
    // Reads refresh whenever entries or anything here changes.
    const read = <Result, Args = void>(url: (args: Args) => string) => builder.query<Result, Args>({ query: url, providesTags: ['Worklog', 'Timesheet'] });
    const write = <Result, Args>(method: string, url: (args: Args) => string, body?: (args: Args) => unknown) =>
      builder.mutation<Result, Args>({ query: args => ({ url: url(args), method, ...(body ? { body: body(args) } : {}) }), invalidatesTags: (_result, error) => (error ? [] : ['Worklog', 'Timesheet', 'Projects']) });
    return {
      getMyWeek: read<MyWeek, string>(date => `/worklog/week?date=${date}`),
      submitWeek: write<unknown, string>('POST', () => '/worklog/week/submit', weekStart => ({ weekStart })),
      recallWeek: write<unknown, string>('POST', () => '/worklog/week/recall', weekStart => ({ weekStart })),
      requestLateEntry: write<unknown, { date: string; reason: string }>('POST', () => '/worklog/late-requests', body => body),
      getMyStatus: read<MyStatus, string>(date => `/worklog/status?date=${date}`),
      saveMyStatus: write<unknown, { date: string; next: string; blocker: string; blockerProjectId: string | null }>('PUT', () => '/worklog/status', body => body),
      resolveBlocker: write<unknown, string>('POST', id => `/worklog/blockers/${id}/resolve`),
      getPins: read<{ pins: Pin[] }>(() => '/worklog/pins'),
      savePins: write<unknown, { projectId: string; activityId: string }[]>('PUT', () => '/worklog/pins', pins => ({ pins })),
      copyEntries: write<{ created: number; skipped: { date: string; reason: string }[] }, { to: string }>('POST', () => '/worklog/copy', body => body),
      getMySummary: read<{ month: string; totalHours: number; daysLogged: number; projects: NamedHours[] }, string>(month => `/worklog/summary?month=${month}`),

      getTeamDay: read<{ date: string; today: string; people: PersonDay[]; canRemind: boolean }, string>(date => `/worklog/team/day?date=${date}`),
      remindTeam: write<{ recipients: number; sent: number; skipped: number; failed: number }, { date: string; employeeIds?: string[] }>('POST', () => '/worklog/team/remind', body => body),
      getBlockers: read<{ blockers: Blocker[] }>(() => '/worklog/team/blockers'),
      getSubmittedWeeks: read<{ enabled: boolean; weeks: SubmittedWeek[] }, string>(status => `/worklog/team/weeks?status=${status}`),
      getWeekEntries: read<{ entries: (Done & { date: string; taskRef: string })[] }, string>(id => `/worklog/team/weeks/${id}`),
      decideWeeks: write<{ done: number; skipped: number }, { ids: string[]; decision: 'approved' | 'returned'; comment?: string }>('POST', () => '/worklog/team/weeks/decide', body => body),
      getLateRequests: read<{ requests: LateRequest[] }>(() => '/worklog/team/late-requests'),
      decideLateRequest: write<unknown, { id: string; decision: 'approved' | 'refused' }>('POST', ({ id }) => `/worklog/team/late-requests/${id}/decide`, ({ decision }) => ({ decision })),
      getWorkload: read<Workload, string>(date => `/worklog/team/workload?date=${date}`),

      getInsights: read<Insights, { from: string; to: string }>(({ from, to }) => `/worklog/insights?from=${from}&to=${to}`),
      getCapacity: read<Capacity>(() => '/worklog/insights/capacity'),

      getTimesheetSettings: read<{ settings: Settings }>(() => '/worklog/admin/settings'),
      saveTimesheetSettings: write<unknown, Partial<Settings>>('PUT', () => '/worklog/admin/settings', body => body),
      getAssignments: read<{ assignments: { projectId: string; memberIds: string[] }[]; people: Person[] }>(() => '/worklog/admin/assignments'),
      saveAssignment: write<unknown, { projectId: string; memberIds: string[] }>('PUT', ({ projectId }) => `/worklog/admin/assignments/${projectId}`, ({ memberIds }) => ({ memberIds })),
      getCompliance: read<{ from: string; to: string; people: Attendance[] }, { from: string; to: string }>(({ from, to }) => `/worklog/admin/compliance?from=${from}&to=${to}`),
      getEmployeeEntries: read<{ entries: AdminEntry[] }, { employeeId: string; from: string; to: string }>(({ employeeId, from, to }) => `/worklog/admin/entries?employeeId=${employeeId}&from=${from}&to=${to}`),
      addCorrection: write<unknown, Record<string, unknown>>('POST', () => '/worklog/admin/entries', body => body),
      correctEntry: write<unknown, Record<string, unknown> & { id: string }>('PATCH', ({ id }) => `/worklog/admin/entries/${id}`, ({ id, ...body }) => body),
      removeEntry: write<unknown, { id: string; version: number; reason: string }>('DELETE', ({ id }) => `/worklog/admin/entries/${id}`, ({ id, ...body }) => body),
      getHistory: read<{ items: HistoryItem[]; page: number; pages: number; total: number }, { page: number; userId: string }>(({ page, userId }) => `/worklog/admin/history?page=${page}${userId ? `&userId=${userId}` : ''}`),
      importHours: write<ImportResult, { csv: string; dryRun: boolean; defaultProjectId: string | null; defaultActivityId: string | null }>('POST', () => '/worklog/admin/import', body => body),
    };
  },
});

export const {
  useGetMyWeekQuery, useSubmitWeekMutation, useRecallWeekMutation, useRequestLateEntryMutation, useGetMyStatusQuery, useSaveMyStatusMutation, useResolveBlockerMutation,
  useGetPinsQuery, useSavePinsMutation, useCopyEntriesMutation, useGetMySummaryQuery,
  useGetTeamDayQuery, useRemindTeamMutation, useGetBlockersQuery, useGetSubmittedWeeksQuery, useGetWeekEntriesQuery, useDecideWeeksMutation, useGetLateRequestsQuery, useDecideLateRequestMutation, useGetWorkloadQuery,
  useGetInsightsQuery, useGetCapacityQuery,
  useGetTimesheetSettingsQuery, useSaveTimesheetSettingsMutation, useGetAssignmentsQuery, useSaveAssignmentMutation, useGetComplianceQuery, useGetEmployeeEntriesQuery, useAddCorrectionMutation, useCorrectEntryMutation, useRemoveEntryMutation, useGetHistoryQuery, useImportHoursMutation,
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
