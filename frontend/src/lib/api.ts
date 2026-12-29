import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { RootState } from './store';
import { codedMessage } from './errorCodes';

// Base query with authentication
const baseQuery = fetchBaseQuery({
  baseUrl: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api',
  credentials: 'include',
  prepareHeaders: (headers, { getState }) => {
    const token = (getState() as RootState).auth.accessToken;
    if (token) {
      headers.set('authorization', `Bearer ${token}`);
    }
    return headers;
  },
});

// Base query with re-authentication


const baseQueryWithReauth = async (args: any, queryApi: any, extraOptions: any) => {
  let result = await baseQuery(args, queryApi, extraOptions);
  const path = typeof args === 'string' ? args : args.url;
  if (result.error?.status === 401 && !path.startsWith('/auth/')) {
    const { default: authService } = await import('./authService');
    const token = await authService.refreshToken();
    if (token) result = await baseQuery(args, queryApi, extraOptions);
  }
  // An error with a code reads "TS-001: A day cannot have more than 24 hours." wherever the screens show it.
  const data = result.error?.data as any;
  if (data?.errorCode && data.error) result = { ...result, error: { ...result.error, data: { ...data, error: codedMessage(data) } } } as typeof result;
  return result;
};

// A holiday change shows on every calendar: the holiday list, leave screens and the timesheet weeks all refresh.
const HOLIDAY_TAGS: ('Holidays' | 'Leaves' | 'Timesheet')[] = ['Holidays', 'Leaves', 'Timesheet'];

export const api = createApi({
  baseQuery: baseQueryWithReauth,
  keepUnusedDataFor: 30,
  tagTypes: ['Claims', 'Policy', 'Users', 'Leaves', 'Holidays', 'Grievances', 'Clients', 'Projects', 'Activities', 'Timesheet'],
  // Screens left open pick up changes made elsewhere (a new holiday, a decided request) when the person comes back to
  // the tab or the connection returns. Only the queries on screen are fetched again (setupListeners in store.ts).
  refetchOnFocus: true,
  refetchOnReconnect: true,
  endpoints: (builder) => ({
    // Authentication
    token: builder.mutation({
      query: (credentials) => ({
        url: '/auth/token/',
        method: 'POST',
        body: credentials,
      }),
    }),
    refresh: builder.mutation({
      query: () => ({
        url: '/auth/refresh/',
        method: 'POST',
      }),
    }),
    logout: builder.mutation({
      query: () => ({
        url: '/auth/logout/',
        method: 'POST',
      }),
    }),
    getProfile: builder.query({
      query: () => '/auth/me/',
    }),
    updateProfile: builder.mutation({
      query: (profile) => ({
        url: '/auth/me/',
        method: 'PATCH',
        body: profile,
      }),
    }),
    uploadAvatar: builder.mutation({
      query: (file: File) => {
        const formData = new FormData();
        formData.append('avatar', file);
        return {
          url: '/auth/avatar/',
          method: 'POST',
          body: formData,
        };
      },
    }),
    changePassword: builder.mutation({
      query: (passwords) => ({
        url: '/auth/change-password/',
        method: 'POST',
        body: passwords,
      }),
    }),
    forgotPassword: builder.mutation({
      query: (data) => ({
        url: '/auth/forgot-password/',
        method: 'POST',
        body: data,
      }),
    }),
    resetPassword: builder.mutation({
      query: (data) => ({
        url: '/auth/reset-password/',
        method: 'POST',
        body: data,
      }),
    }),

    // Policy
    getPolicy: builder.query({
      query: () => '/policy/current',
      transformResponse: (response: any) => response.policy,
      providesTags: ['Policy'],
    }),
    updatePolicy: builder.mutation({
      query: (policy) => ({
        url: '/policy',
        method: 'PUT',
        body: policy,
      }),
      invalidatesTags: ['Policy'],
    }),
    getPolicyHistory: builder.query({
      query: () => '/policy/history',
      providesTags: ['Policy'],
    }),
    // The INR rates the server uses when it saves a claim (policy rates when set, otherwise live).
    getExchangeRates: builder.query({
      query: () => '/policy/exchange-rates',
      transformResponse: (response: any) => response.rates as Record<string, number>,
      providesTags: ['Policy'],
    }),

    // Claims
    createClaim: builder.mutation({
      query: ({ claimData, files, fileMapping }) => {
        const formData = new FormData();
        formData.append('claimData', JSON.stringify(claimData));
        formData.append('fileMapping', JSON.stringify(fileMapping || {}));

        // Add files to form data
        if (files && files.length > 0) {
          files.forEach((file: File) => {
            formData.append('files', file);
          });
        }

        return {
          url: '/claims',
          method: 'POST',
          body: formData,
          prepareHeaders: (headers: Headers) => {
            // Remove Content-Type header to let browser set it with boundary
            headers.delete('Content-Type');
            return headers;
          },
        };
      },
      invalidatesTags: ['Claims'],
    }),
    uploadClaimFile: builder.mutation({
      query: ({ claimId, file }: {
        claimId: string;
        file: File;
      }) => {
        const formData = new FormData();
        formData.append('file', file);

        return {
          url: `/claims/${claimId}/upload`,
          method: 'POST',
          body: formData,
          // Don't set Content-Type header - let the browser set it with boundary
          prepareHeaders: (headers: Headers) => {
            // Remove any Content-Type header to let the browser set it correctly for FormData
            headers.delete('Content-Type');
            return headers;
          },
        };
      },
      invalidatesTags: ['Claims'],
    }),
    getClaims: builder.query({
      query: (params = {}) => ({
        url: '/claims',
        params: {
          limit: 50, // Increase default limit from 20 to 50
          ...params
        },
      }),
      transformResponse: (response: any) => {
        // Return the full response object with claims array and pagination info
        return response;
      },
      providesTags: ['Claims'],
    }),
    getClaimStats: builder.query({
      query: (params = {}) => ({
        url: '/claims/stats',
        params,
      }),
      transformResponse: (response: any) => response.stats || response,
      providesTags: ['Claims'],
    }),
    getClaim: builder.query({
      query: (id) => `/claims/${id}`,
      transformResponse: (response: any) => response.claim || response,
      providesTags: (result, error, id) => [{ type: 'Claims', id }],
    }),
    updateClaim: builder.mutation({
      query: ({ id, claimData, files, fileMapping, ...claim }) => {
        // If files are provided, use FormData
        if (files && files.length > 0) {
          const formData = new FormData();
          formData.append('claimData', JSON.stringify(claimData || claim));
          formData.append('fileMapping', JSON.stringify(fileMapping || {}));

          // Add files to form data
          files.forEach((file: File) => {
            // Only add new files (not existing ones)
            if (!(file as any).isExisting) {
              formData.append('files', file);
            }
          });

          return {
            url: `/claims/${id}`,
            method: 'PATCH',
            body: formData,
            prepareHeaders: (headers: Headers) => {
              headers.delete('Content-Type');
              return headers;
            },
          };
        } else {
          // No files, use regular JSON
          return {
            url: `/claims/${id}`,
            method: 'PATCH',
            body: claimData || claim,
          };
        }
      },
      invalidatesTags: (result, error, { id }) => [
        { type: 'Claims', id },
        'Claims',
      ],
    }),
    financeApprove: builder.mutation({
      query: ({ id, action, reason, notes }) => ({
        url: `/claims/${id}/finance-approve`,
        method: 'POST',
        body: { action, notes, reason },
      }),
      invalidatesTags: (result, error, { id }) => [
        { type: 'Claims', id },
        'Claims',
      ],
    }),
    markPaid: builder.mutation({
      query: ({ id, channel, reference, file }) => {
        const formData = new FormData();
        formData.append('channel', channel);
        if (reference) formData.append('reference', reference);
        if (file) formData.append('file', file);
        return {
          url: `/claims/${id}/mark-paid`,
          method: 'POST',
          body: formData,
          prepareHeaders: (headers: Headers) => {
            headers.delete('Content-Type');
            return headers;
          },
        };
      },
      invalidatesTags: (result, error, { id }) => [
        { type: 'Claims', id },
        'Claims',
      ],
    }),
    deleteClaim: builder.mutation({
      query: (id) => ({
        url: `/claims/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['Claims'],
    }),

    // Leaves
    createLeave: builder.mutation({
      query: (leave) => ({
        url: '/leaves',
        method: 'POST',
        body: leave,
      }),
      invalidatesTags: ['Leaves'],
    }),
    createBulkLeaves: builder.mutation({
      query: (leaves) => ({
        url: '/leaves/bulk',
        method: 'POST',
        body: { leaves },
      }),
      invalidatesTags: ['Leaves'],
    }),
    getLeaves: builder.query({
      query: (params = {}) => ({
        url: '/leaves',
        params,
      }),
      transformResponse: (response: any) => response,
      providesTags: ['Leaves'],
    }),
    getPendingLeaves: builder.query({
      query: (params = {}) => ({
        url: '/leaves/pending',
        params,
      }),
      transformResponse: (response: any) => response,
      providesTags: ['Leaves'],
    }),
    getLeaveAnalytics: builder.query({
      query: (params = {}) => ({
        url: '/leaves/analytics',
        params,
      }),
      transformResponse: (response: any) => response,
      providesTags: ['Leaves'],
    }),
    getTodayLeaves: builder.query({
      query: () => '/leaves/today',
      transformResponse: (response: any) => response,
      providesTags: ['Leaves'],
    }),
    getLeavesByDateRange: builder.query({
      query: ({ startDate, endDate }) => ({
        url: '/leaves/by-date-range',
        params: { startDate, endDate },
      }),
      transformResponse: (response: any) => response,
      providesTags: ['Leaves'],
    }),
    updateLeave: builder.mutation({
      query: ({ id, ...leave }) => ({
        url: `/leaves/${id}`,
        method: 'PUT',
        body: leave,
      }),
      invalidatesTags: (result, error, { id }) => [
        { type: 'Leaves', id },
        'Leaves',
      ],
    }),
    approveLeave: builder.mutation({
      query: ({ id, action, notes, rejectionReason }) => ({
        url: `/leaves/${id}/approve`,
        method: 'POST',
        body: { action, notes, rejectionReason },
      }),
      invalidatesTags: (result, error, { id }) => [
        { type: 'Leaves', id },
        'Leaves',
      ],
    }),
    deleteLeave: builder.mutation({
      query: (id: string) => ({
        url: `/leaves/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: (result, error, id) => [
        { type: 'Leaves', id },
        'Leaves',
      ],
    }),

    // Grievances
    getGrievanceMeta: builder.query({
      query: () => '/feedback/meta',
    }),
    getGrievances: builder.query({
      query: (params: { scope?: 'mine' | 'all'; status?: string; category?: string; feedbackType?: string } = {}) => ({
        url: '/feedback',
        params,
      }),
      providesTags: ['Grievances'],
    }),
    getGrievanceSummary: builder.query({
      query: () => '/feedback/summary',
      providesTags: ['Grievances'],
    }),
    getGrievance: builder.query({
      query: (grievanceId: string) => `/feedback/${grievanceId}`,
      providesTags: (result, error, grievanceId) => [{ type: 'Grievances', id: grievanceId }],
    }),
    createGrievance: builder.mutation({
      query: ({ category, subject, description, incidentDate, files, feedbackType }: {
        feedbackType?: string;
        category: string;
        subject: string;
        description: string;
        incidentDate?: string;
        files: File[];
      }) => {
        const formData = new FormData();
        formData.append('category', category);
        if (feedbackType) formData.append('feedbackType', feedbackType);
        formData.append('subject', subject);
        formData.append('description', description);
        if (incidentDate) formData.append('incidentDate', incidentDate);
        files.forEach((file) => formData.append('files', file));
        return {
          url: '/feedback',
          method: 'POST',
          body: formData,
        };
      },
      invalidatesTags: ['Grievances'],
    }),
    updateGrievanceStatus: builder.mutation({
      query: ({ grievanceId, status, note, expectedStatus }: { grievanceId: string; status: string; note?: string; expectedStatus?: string }) => ({
        url: `/feedback/${grievanceId}/status`,
        method: 'PATCH',
        body: { status, note, expectedStatus },
      }),
      invalidatesTags: (result, error, { grievanceId }) => [
        { type: 'Grievances', id: grievanceId },
        'Grievances',
      ],
    }),

    // Holidays
    getHolidays: builder.query({
      query: (params = {}) => ({
        url: '/holidays',
        params,
      }),
      providesTags: ['Holidays'],
    }),
    createHoliday: builder.mutation({
      query: (holiday) => ({
        url: '/holidays',
        method: 'POST',
        body: holiday,
      }),
      invalidatesTags: HOLIDAY_TAGS,
    }),
    updateHoliday: builder.mutation({
      query: ({ id, ...holiday }) => ({
        url: `/holidays/${id}`,
        method: 'PUT',
        body: holiday,
      }),
      invalidatesTags: HOLIDAY_TAGS,
    }),
    deleteHoliday: builder.mutation({
      query: (id: string) => ({
        url: `/holidays/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: HOLIDAY_TAGS,
    }),

    // Timesheet lists: clients, projects and activities (admins manage, everyone reads active ones)
    getClients: builder.query({
      query: (params = {}) => ({ url: '/clients', params }),
      providesTags: ['Clients'],
    }),
    createClient: builder.mutation({
      query: (body) => ({ url: '/clients', method: 'POST', body }),
      invalidatesTags: ['Clients', 'Projects'],
    }),
    updateClient: builder.mutation({
      query: ({ id, ...body }) => ({ url: `/clients/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Clients', 'Projects'],
    }),
    getProjects: builder.query({
      query: (params = {}) => ({ url: '/projects', params }),
      providesTags: ['Projects'],
    }),
    createProject: builder.mutation({
      query: (body) => ({ url: '/projects', method: 'POST', body }),
      invalidatesTags: ['Projects', 'Activities'],
    }),
    updateProject: builder.mutation({
      query: ({ id, ...body }) => ({ url: `/projects/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Projects', 'Activities'],
    }),
    getActivities: builder.query({
      query: (params = {}) => ({ url: '/activities', params }),
      providesTags: ['Activities'],
    }),
    createActivity: builder.mutation({
      query: (body) => ({ url: '/activities', method: 'POST', body }),
      invalidatesTags: ['Activities'],
    }),
    updateActivity: builder.mutation({
      query: ({ id, ...body }) => ({ url: `/activities/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Activities'],
    }),

    // Timesheet entries of the signed-in employee
    getTimesheetStatus: builder.query<{ enabled: boolean }, void>({
      query: () => '/timesheets/status',
    }),
    getTimesheet: builder.query({
      query: (params = {}) => ({ url: '/timesheets', params }),
      providesTags: ['Timesheet'],
    }),
    // Read-only views for managers, finance and admins
    getTimesheetSummary: builder.query({
      query: (params = {}) => ({ url: '/timesheets/summary', params }),
      providesTags: ['Timesheet'],
    }),
    // Project progress: who worked on a project and how much. Each person gets the projects they manage.
    getProjectProgressList: builder.query({
      query: (params = {}) => ({ url: '/timesheets/projects', params }),
      providesTags: ['Timesheet', 'Projects'],
    }),
    getProjectProgress: builder.query({
      query: ({ id, ...params }) => ({ url: `/timesheets/projects/${id}`, params }),
      providesTags: ['Timesheet', 'Projects'],
    }),
    // The team's daily reports (DSR) for one day. A manager gets their own team.
    getTeamDsr: builder.query({
      query: (params) => ({ url: '/timesheets/team', params }),
      providesTags: ['Timesheet', 'Leaves'],
    }),
    getEmployeeTimesheet: builder.query({
      query: ({ id, ...params }) => ({ url: `/timesheets/employee/${id}`, params }),
      providesTags: ['Timesheet'],
    }),
    // Add many entries from the Excel template. dryRun only checks the file and saves nothing.
    importTimesheet: builder.mutation({
      query: ({ file, dryRun }) => {
        const body = new FormData();
        body.append('file', file);
        return { url: '/timesheets/import', method: 'POST', params: dryRun ? { dryRun: true } : undefined, body };
      },
      invalidatesTags: (_result, _error, arg) => (arg.dryRun ? [] : ['Timesheet']),
    }),
    // Rows typed into the quick entry sheet. dryRun only checks them and saves nothing.
    submitTimesheetSheet: builder.mutation({
      query: ({ rows, dryRun }) => ({ url: '/timesheets/sheet', method: 'POST', params: dryRun ? { dryRun: true } : undefined, body: { rows } }),
      invalidatesTags: (_result, _error, arg) => (arg.dryRun ? [] : ['Timesheet']),
    }),
    saveTimesheetEntry: builder.mutation({
      query: (body) => ({ url: '/timesheets', method: 'POST', body }),
      invalidatesTags: ['Timesheet'],
    }),
    updateTimesheetEntry: builder.mutation({
      query: ({ id, ...body }) => ({ url: `/timesheets/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Timesheet'],
    }),
    deleteTimesheetEntry: builder.mutation({
      query: (id: string) => ({ url: `/timesheets/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Timesheet'],
    }),

    // Users (Admin only)
    getUsers: builder.query({
      query: (params = {}) => ({
        url: '/users',
        params,
      }),
      providesTags: ['Users'],
    }),
    createUser: builder.mutation({
      query: (user) => ({
        url: '/users',
        method: 'POST',
        body: user,
      }),
      invalidatesTags: ['Users'],
    }),
    updateUser: builder.mutation({
      query: ({ id, ...user }) => ({
        url: `/users/${id}`,
        method: 'PATCH',
        body: user,
      }),
      invalidatesTags: ['Users'],
    }),
    deactivateUser: builder.mutation({
      query: (id: string) => ({
        url: `/users/${id}/deactivate`,
        method: 'PATCH',
      }),
      invalidatesTags: ['Users'],
    }),
    activateUser: builder.mutation({
      query: (id: string) => ({
        url: `/users/${id}/activate`,
        method: 'PATCH',
      }),
      invalidatesTags: ['Users'],
    }),
    resetUserPassword: builder.mutation({
      query: ({ id, password }) => ({
        url: `/users/${id}/reset-password`,
        method: 'PATCH',
        body: { password },
      }),
      invalidatesTags: ['Users'],
    }),
    deleteUser: builder.mutation({
      query: (id) => ({
        url: `/users/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['Users'],
    }),

    // Get employee names for filtering
    getEmployeeNames: builder.query({
      query: () => '/users/employee-names',
      providesTags: ['Users'],
    }),
  }),
});

export const {
  // Authentication
  useTokenMutation,
  useRefreshMutation,
  useLogoutMutation,
  useGetProfileQuery,
  useUpdateProfileMutation,
  useUploadAvatarMutation,
  useChangePasswordMutation,
  useForgotPasswordMutation,
  useResetPasswordMutation,

  // Policy
  useGetPolicyQuery,
  useUpdatePolicyMutation,
  useGetPolicyHistoryQuery,
  useGetExchangeRatesQuery,

  // Claims
  useCreateClaimMutation,
  useUploadClaimFileMutation,
  useGetClaimsQuery,
  useGetClaimQuery,
  useUpdateClaimMutation,
  useFinanceApproveMutation,
  useMarkPaidMutation,
  useDeleteClaimMutation,
  useGetClaimStatsQuery,

  // Users
  useGetUsersQuery,
  useCreateUserMutation,
  useUpdateUserMutation,
  useDeactivateUserMutation,
  useActivateUserMutation,
  useResetUserPasswordMutation,
  useDeleteUserMutation,
  // Leaves
  useCreateLeaveMutation,
  useCreateBulkLeavesMutation,
  useGetLeavesQuery,
  useGetPendingLeavesQuery,
  useGetLeaveAnalyticsQuery,
  useGetTodayLeavesQuery,
  useGetLeavesByDateRangeQuery,
  useUpdateLeaveMutation,
  useApproveLeaveMutation,
  useDeleteLeaveMutation,
  useGetEmployeeNamesQuery,

  // Holidays
  useGetHolidaysQuery,
  useCreateHolidayMutation,
  useUpdateHolidayMutation,
  useDeleteHolidayMutation,

  // Timesheet lists
  useGetClientsQuery,
  useCreateClientMutation,
  useUpdateClientMutation,
  useGetProjectsQuery,
  useCreateProjectMutation,
  useUpdateProjectMutation,
  useGetActivitiesQuery,
  useCreateActivityMutation,
  useUpdateActivityMutation,

  // Timesheet
  useGetTimesheetStatusQuery,
  useGetTimesheetQuery,
  useGetTimesheetSummaryQuery,
  useGetEmployeeTimesheetQuery,
  useGetProjectProgressListQuery,
  useGetProjectProgressQuery,
  useGetTeamDsrQuery,
  useImportTimesheetMutation,
  useSubmitTimesheetSheetMutation,
  useSaveTimesheetEntryMutation,
  useUpdateTimesheetEntryMutation,
  useDeleteTimesheetEntryMutation,

  // Grievances
  useGetGrievanceMetaQuery,
  useGetGrievancesQuery,
  useGetGrievanceSummaryQuery,
  useGetGrievanceQuery,
  useCreateGrievanceMutation,
  useUpdateGrievanceStatusMutation,
} = api;
