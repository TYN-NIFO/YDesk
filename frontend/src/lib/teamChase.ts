import { api } from './api';

// A Manager's list of people with working days that have no timesheet. Names and days only.
export type ChasePerson = { employeeId: string; name: string; missing: string[] };

const chaseApi = api.enhanceEndpoints({ addTagTypes: ['Worklog'] }).injectEndpoints({
  endpoints: (builder) => ({
    getTeamChase: builder.query<{ from: string; to: string; people: ChasePerson[] }, { from: string; to: string }>({
      query: ({ from, to }) => `/worklog/team/chase?from=${from}&to=${to}`,
      providesTags: ['Worklog', 'Timesheet']
    })
  })
});

export const { useGetTeamChaseQuery } = chaseApi;
